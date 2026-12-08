CREATE TABLE "ownership_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"granted_by_user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	"outcome" text,
	CONSTRAINT "ownership_grants_applied" CHECK (("ownership_grants"."applied_at" IS NULL) = ("ownership_grants"."outcome" IS NULL)),
	CONSTRAINT "ownership_grants_reason" CHECK (length(btrim("ownership_grants"."reason")) BETWEEN 10 AND 500)
);
--> statement-breakpoint
ALTER TABLE "ownership_grants" ADD CONSTRAINT "ownership_grants_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_grants" ADD CONSTRAINT "ownership_grants_granted_by_user_id_users_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_grants" ADD CONSTRAINT "ownership_grants_household_id_member_id_household_members_household_id_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."household_members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ownership_grants_pending" ON "ownership_grants" USING btree ("household_id") WHERE "ownership_grants"."applied_at" IS NULL;--> statement-breakpoint

-- Admin ownership recovery (#268, ADR 0012 §Departures item 7, ADM-04). The instance admin, outside
-- any household, records a grant through fiscus_admin_grant_ownership(), which checks they're an
-- admin and the instance setting is on. The worker applies it in the household's context, as the
-- system, recording it as the admin's and telling every member. Everyone in the household can read
-- grants made in it; nothing else writes them.
ALTER TABLE ownership_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ownership_grants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ownership_grants_select ON ownership_grants FOR SELECT USING (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
);
--> statement-breakpoint
CREATE POLICY ownership_grants_apply ON ownership_grants FOR UPDATE
  USING (household_id = fiscus_household() AND fiscus_is_system())
  WITH CHECK (household_id = fiscus_household() AND fiscus_is_system());
--> statement-breakpoint
CREATE TRIGGER ownership_grants_mark_write AFTER INSERT OR UPDATE OR DELETE ON ownership_grants
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint
ALTER TABLE ownership_grants ALTER CONSTRAINT "ownership_grants_household_id_member_id_household_members_household_id_id_fk"
  DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
GRANT SELECT ON households, household_members, users, instance_settings TO fiscus_steward;
--> statement-breakpoint
GRANT SELECT, INSERT ON ownership_grants TO fiscus_steward;
--> statement-breakpoint

-- Is the context an instance admin, outside any household, in the api?
CREATE FUNCTION fiscus_is_instance_admin_context() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT session_user <> 'fiscus_worker' AND fiscus_household() IS NULL AND EXISTS (
      SELECT 1 FROM users u WHERE u.id = fiscus_user() AND u.is_instance_admin AND u.disabled_at IS NULL)
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_is_instance_admin_context() OWNER TO fiscus_steward;
--> statement-breakpoint

-- What the admin sees of every household (ADM-03): name, status, members' names, emails and roles,
-- and a grant waiting to be applied. Nothing inside them.
CREATE FUNCTION fiscus_admin_households()
  RETURNS TABLE (id uuid, name text, status text, created_at timestamptz, members jsonb,
                 pending_member_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NOT fiscus_is_instance_admin_context() THEN
      RAISE EXCEPTION 'fiscus_admin_households needs an instance admin in context';
    END IF;
    RETURN QUERY
      SELECT h.id, h.name, h.status::text, h.created_at,
        coalesce((SELECT jsonb_agg(jsonb_build_object(
                   'memberId', m.id, 'displayName', m.display_name, 'email', u.email,
                   'role', m.role) ORDER BY m.joined_at, m.id)
                  FROM household_members m LEFT JOIN users u ON u.id = m.user_id
                  WHERE m.household_id = h.id AND m.left_at IS NULL), '[]'::jsonb),
        (SELECT g.member_id FROM ownership_grants g WHERE g.household_id = h.id AND g.applied_at IS NULL)
      FROM households h ORDER BY h.created_at, h.id;
  END
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_admin_households() OWNER TO fiscus_steward;
--> statement-breakpoint

-- Records a grant: an admin, with the setting on, for a current member with a login who isn't an
-- owner, in an active household, one at a time. Returns its id.
CREATE FUNCTION fiscus_admin_grant_ownership(p_household uuid, p_member uuid, p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_id uuid := gen_random_uuid();
  BEGIN
    IF NOT fiscus_is_instance_admin_context() THEN
      RAISE EXCEPTION 'fiscus_admin_grant_ownership needs an instance admin in context'
        USING ERRCODE = '42501';
    END IF;
    IF coalesce((SELECT s.value FROM instance_settings s WHERE s.key = 'admin.ownershipRecovery'),
                'false'::jsonb) <> 'true'::jsonb THEN
      RAISE EXCEPTION 'Admin ownership recovery is off'
        USING ERRCODE = '23514', CONSTRAINT = 'ownership_grants_recovery_off';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM household_members m JOIN households h ON h.id = m.household_id
      WHERE m.id = p_member AND m.household_id = p_household AND m.left_at IS NULL
        AND m.user_id IS NOT NULL AND m.role <> 'owner' AND h.status = 'active') THEN
      RAISE EXCEPTION 'Only a current member with a login, who isn''t an owner, can be made one'
        USING ERRCODE = '23514', CONSTRAINT = 'ownership_grants_member';
    END IF;
    INSERT INTO ownership_grants (id, household_id, member_id, granted_by_user_id, reason)
      VALUES (v_id, p_household, p_member, fiscus_user(), p_reason);
    RETURN v_id;
  END
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_admin_grant_ownership(uuid, uuid, text) OWNER TO fiscus_steward;
--> statement-breakpoint

-- For the worker: grants to apply, ids only, for a session logged in as fiscus_worker.
CREATE FUNCTION fiscus_pending_ownership_grants()
  RETURNS TABLE (grant_id uuid, household_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT g.id, g.household_id FROM ownership_grants g
    WHERE session_user = 'fiscus_worker' AND g.applied_at IS NULL ORDER BY g.created_at
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_pending_ownership_grants() OWNER TO fiscus_steward;
