CREATE TABLE "departure_protections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"started_by_member_id" uuid NOT NULL,
	"frozen_before" date NOT NULL,
	"departing_member_ids" uuid[] NOT NULL,
	"agreed_member_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone DEFAULT (now() + interval '90 days') NOT NULL,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	CONSTRAINT "departure_protections_departing" CHECK (cardinality("departure_protections"."departing_member_ids") >= 1),
	CONSTRAINT "departure_protections_ends" CHECK ("departure_protections"."ends_at" > "departure_protections"."created_at" AND "departure_protections"."ends_at" <= "departure_protections"."created_at" + interval '90 days'),
	CONSTRAINT "departure_protections_closed" CHECK (("departure_protections"."closed_at" IS NULL) = ("departure_protections"."close_reason" IS NULL) AND ("departure_protections"."close_reason" IS NULL OR "departure_protections"."close_reason" IN ('departed', 'agreed', 'expired')))
);
--> statement-breakpoint
ALTER TABLE "departure_protections" ADD CONSTRAINT "departure_protections_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departure_protections" ADD CONSTRAINT "departure_protections_household_id_started_by_member_id_household_members_household_id_id_fk" FOREIGN KEY ("household_id","started_by_member_id") REFERENCES "public"."household_members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "departure_protections_open" ON "departure_protections" USING btree ("household_id") WHERE "departure_protections"."closed_at" IS NULL;
--> statement-breakpoint

-- Departure protection (#258, ADR 0012 §Departures item 3, HH-15, budgeting walkthrough D40). While
-- a departure is contested, any adult member can freeze the household's shared history before a
-- day: no deleting joint accounts or past shared transactions, no editing past attributions,
-- splits or settle-up, and no removing other co-owners. New activity carries on. Everyone in the
-- household sees it. It ends when the departing members have all left, when every adult has
-- agreed, or after 90 days.
ALTER TABLE departure_protections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE departure_protections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY departure_protections_select ON departure_protections FOR SELECT USING (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
);
--> statement-breakpoint
CREATE POLICY departure_protections_insert ON departure_protections FOR INSERT WITH CHECK (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND started_by_member_id = fiscus_member()
);
--> statement-breakpoint
CREATE POLICY departure_protections_update ON departure_protections FOR UPDATE
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid()))
  WITH CHECK (household_id = fiscus_household() AND (SELECT fiscus_context_valid()));
--> statement-breakpoint
CREATE TRIGGER departure_protections_mark_write AFTER INSERT OR UPDATE OR DELETE
  ON departure_protections FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint
ALTER TABLE departure_protections ALTER CONSTRAINT "departure_protections_household_id_started_by_member_id_household_members_household_id_id_fk"
  DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint

GRANT SELECT ON departure_protections TO fiscus_definer;
--> statement-breakpoint

-- The adults it waits on to end by agreement: current owners and members with a login.
CREATE FUNCTION fiscus_household_adults(p_household uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT coalesce(array_agg(m.id ORDER BY m.id), '{}') FROM household_members m
    WHERE m.household_id = p_household AND m.left_at IS NULL AND m.role <> 'viewer'
      AND m.user_id IS NOT NULL
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_household_adults(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint

-- The day before which a household's shared history is frozen, or null: an open protection that
-- hasn't run out, some departing member is still here, and some adult hasn't agreed to end it. So
-- it stops protecting on its own; the api closes it, with the reason, when it next looks.
CREATE FUNCTION fiscus_frozen_before(p_household uuid) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT p.frozen_before FROM departure_protections p
    WHERE p.household_id = p_household AND p.closed_at IS NULL AND p.ends_at > now()
      AND EXISTS (SELECT 1 FROM household_members m
                  WHERE m.household_id = p_household AND m.id = ANY (p.departing_member_ids)
                    AND m.left_at IS NULL)
      AND NOT (fiscus_household_adults(p_household) <@ p.agreed_member_ids)
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_frozen_before(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint

-- Each step, for every role that writes: an adult member starts one, as themselves, for a day no
-- later than today and departing members who are here; one at a time. Then only its agreements
-- grow (each adult adds themselves), and it closes only for a reason that holds. Closed, it never
-- changes again, and nothing deletes one.
CREATE FUNCTION fiscus_departure_protection_steps() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      NEW.created_at := now();
      NEW.ends_at := now() + interval '90 days';
      NEW.agreed_member_ids := '{}';
      NEW.closed_at := NULL;
      NEW.close_reason := NULL;
      IF fiscus_is_system() OR NEW.started_by_member_id IS DISTINCT FROM fiscus_member()
         OR NOT (NEW.started_by_member_id = ANY (fiscus_household_adults(NEW.household_id))) THEN
        RAISE EXCEPTION 'Only an adult member turns on departure protection, as themselves'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.frozen_before > (SELECT (now() AT TIME ZONE h.timezone)::date FROM households h
                              WHERE h.id = NEW.household_id) THEN
        RAISE EXCEPTION 'Protection freezes what happened before a day that has come'
          USING ERRCODE = '23514', CONSTRAINT = 'departure_protections_frozen_before';
      END IF;
      IF EXISTS (SELECT 1 FROM unnest(NEW.departing_member_ids) d(id)
                 WHERE NOT EXISTS (SELECT 1 FROM household_members m
                                   WHERE m.id = d.id AND m.household_id = NEW.household_id
                                     AND m.left_at IS NULL)) THEN
        RAISE EXCEPTION 'Everyone departing must be a current member'
          USING ERRCODE = '23514', CONSTRAINT = 'departure_protections_departing_members';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Departure protection isn''t deleted' USING ERRCODE = '42501';
    END IF;

    IF OLD.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Departure protection that has ended can''t change' USING ERRCODE = '23514';
    END IF;
    IF (NEW.id, NEW.household_id, NEW.started_by_member_id, NEW.frozen_before,
        NEW.departing_member_ids, NEW.created_at, NEW.ends_at)
       IS DISTINCT FROM (OLD.id, OLD.household_id, OLD.started_by_member_id, OLD.frozen_before,
                         OLD.departing_member_ids, OLD.created_at, OLD.ends_at) THEN
      RAISE EXCEPTION 'Only agreements and how it ended change' USING ERRCODE = '23514';
    END IF;
    IF NEW.agreed_member_ids IS DISTINCT FROM OLD.agreed_member_ids THEN
      -- One adult agrees, as themselves, and nothing else changes with it.
      IF fiscus_is_system() OR NEW.closed_at IS NOT NULL
         OR NOT (fiscus_member() = ANY (fiscus_household_adults(NEW.household_id)))
         OR fiscus_member() = ANY (OLD.agreed_member_ids)
         OR NEW.agreed_member_ids IS DISTINCT FROM array_append(OLD.agreed_member_ids, fiscus_member()) THEN
        RAISE EXCEPTION 'An adult member agrees to end it, as themselves, once'
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.closed_at IS NULL THEN
      RETURN NEW;
    END IF;
    NEW.closed_at := now();
    IF (NEW.close_reason = 'expired' AND OLD.ends_at <= now())
       OR (NEW.close_reason = 'agreed'
           AND fiscus_household_adults(NEW.household_id) <@ OLD.agreed_member_ids)
       OR (NEW.close_reason = 'departed' AND NOT EXISTS (
             SELECT 1 FROM household_members m
             WHERE m.household_id = NEW.household_id AND m.id = ANY (OLD.departing_member_ids)
               AND m.left_at IS NULL)) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Departure protection ends only when its departing members have left, every adult agrees, or its 90 days are up'
      USING ERRCODE = '23514', CONSTRAINT = 'departure_protections_close';
  END
$$;
--> statement-breakpoint
CREATE TRIGGER departure_protections_steps BEFORE INSERT OR UPDATE OR DELETE
  ON departure_protections FOR EACH ROW EXECUTE FUNCTION fiscus_departure_protection_steps();
--> statement-breakpoint

-- Is a transaction shared: on a joint account, or attributed to someone (a split part goes by the
-- whole it's part of)? For the trigger below, whoever can see it.
CREATE FUNCTION fiscus_is_shared_transaction(p_transaction uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM transactions t
      WHERE t.id = p_transaction AND (
        (SELECT count(*) FROM account_owners o WHERE o.account_id = t.account_id) > 1
        OR EXISTS (SELECT 1 FROM transaction_attributions a
                   WHERE a.transaction_id IN (t.id, t.parent_id))
      )
    )
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_is_shared_transaction(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint
CREATE FUNCTION fiscus_transaction_day(p_transaction uuid) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT effective_date FROM transactions WHERE id = p_transaction $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_transaction_day(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint
CREATE FUNCTION fiscus_account_owner_count(p_account uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT count(*)::int FROM account_owners WHERE account_id = p_account $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_account_owner_count(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint

-- Refuses changes to frozen shared history from the api (people), for everyone. The worker's sync
-- carries on (new activity, and the bank's own corrections), and a departure's move job, as
-- fiscus_maintenance, still gives the people leaving their package. TG_ARGV[0] is the table:
-- 'transaction', 'attribution', 'settlement' or 'account'.
CREATE FUNCTION fiscus_refuse_frozen_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_household uuid;
    v_before date;
    v_frozen boolean := false;
  BEGIN
    IF current_user <> 'fiscus_app' THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_OP = 'DELETE' THEN v_household := OLD.household_id; ELSE v_household := NEW.household_id; END IF;
    v_before := fiscus_frozen_before(v_household);
    IF v_before IS NULL THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_ARGV[0] = 'transaction' THEN
      IF TG_OP = 'INSERT' THEN
        -- A new split part of a past shared purchase.
        v_frozen := NEW.parent_id IS NOT NULL
          AND fiscus_transaction_day(NEW.parent_id) < v_before
          AND fiscus_is_shared_transaction(NEW.parent_id);
      ELSIF TG_OP = 'DELETE' THEN
        v_frozen := OLD.effective_date < v_before AND fiscus_is_shared_transaction(OLD.id);
      ELSE
        v_frozen := OLD.effective_date < v_before
          AND ((OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
               OR OLD.has_splits IS DISTINCT FROM NEW.has_splits)
          AND fiscus_is_shared_transaction(OLD.id);
      END IF;
    ELSIF TG_ARGV[0] = 'attribution' THEN
      IF TG_OP = 'DELETE' THEN
        v_frozen := fiscus_transaction_day(OLD.transaction_id) < v_before;
      ELSE
        v_frozen := fiscus_transaction_day(NEW.transaction_id) < v_before;
      END IF;
    ELSIF TG_ARGV[0] = 'settlement' THEN
      IF TG_OP = 'INSERT' THEN
        v_frozen := NEW.date < v_before;
      ELSIF TG_OP = 'DELETE' THEN
        v_frozen := OLD.date < v_before;
      ELSE
        v_frozen := OLD.date < v_before OR NEW.date < v_before;
      END IF;
    ELSIF TG_ARGV[0] = 'account' THEN
      v_frozen := TG_OP = 'DELETE' AND fiscus_account_owner_count(OLD.id) > 1;
    END IF;
    IF v_frozen THEN
      RAISE EXCEPTION 'Shared history before % is protected', v_before
        USING ERRCODE = 'check_violation', CONSTRAINT = 'departure_protection';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
$$;
--> statement-breakpoint
CREATE TRIGGER transactions_departure_protection BEFORE INSERT OR UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_frozen_change('transaction');
--> statement-breakpoint
CREATE TRIGGER transaction_attributions_departure_protection BEFORE INSERT OR UPDATE OR DELETE
  ON transaction_attributions FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_frozen_change('attribution');
--> statement-breakpoint
CREATE TRIGGER settlements_departure_protection BEFORE INSERT OR UPDATE OR DELETE ON settlements
  FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_frozen_change('settlement');
--> statement-breakpoint
CREATE TRIGGER accounts_departure_protection BEFORE DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_frozen_change('account');
