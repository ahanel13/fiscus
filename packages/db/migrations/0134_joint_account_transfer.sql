ALTER TYPE "public"."consent_request_kind" ADD VALUE 'joint_account_transfer';--> statement-breakpoint
DROP INDEX "consent_requests_pending";--> statement-breakpoint
ALTER TABLE "consent_requests" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "consent_requests" ADD CONSTRAINT "consent_requests_household_id_account_id_accounts_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."accounts"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "consent_requests_pending" ON "consent_requests" USING btree ("household_id","kind","member_id",coalesce("account_id", "household_id")) WHERE "consent_requests"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "consent_requests" ADD CONSTRAINT "consent_requests_account" CHECK (("consent_requests"."account_id" IS NULL) = ("consent_requests"."kind"::text = 'income_split'));--> statement-breakpoint

-- Taking a joint account along when moving out (#265, ADR 0012 step 3, budgeting walkthrough D41):
-- whoever asks and whoever's asked must both own the account, checked here for every role.
ALTER TABLE consent_requests ALTER CONSTRAINT "consent_requests_household_id_account_id_accounts_household_id_id_fk"
  DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
CREATE FUNCTION fiscus_owns_account(p_account uuid, p_member uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM account_owners WHERE account_id = p_account AND member_id = p_member) $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_owns_account(uuid, uuid) OWNER TO fiscus_definer;
--> statement-breakpoint
CREATE FUNCTION fiscus_consent_request_starts() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NEW.kind::text = 'joint_account_transfer'
       AND NOT (fiscus_owns_account(NEW.account_id, NEW.requested_by_member_id)
                AND fiscus_owns_account(NEW.account_id, NEW.member_id)) THEN
      RAISE EXCEPTION 'Only another owner of a joint account you own can be asked'
        USING ERRCODE = '23514', CONSTRAINT = 'consent_requests_joint_owners';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER consent_requests_starts BEFORE INSERT ON consent_requests
  FOR EACH ROW EXECUTE FUNCTION fiscus_consent_request_starts();
--> statement-breakpoint
-- A request's account never changes either (0114's rules, with the new column).
CREATE OR REPLACE FUNCTION fiscus_consent_request_ends() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'A consent request that has ended can''t change' USING ERRCODE = '23514';
    END IF;
    IF (NEW.id, NEW.household_id, NEW.kind, NEW.requested_by_member_id, NEW.member_id,
        NEW.account_id, NEW.created_at, NEW.expires_at)
       IS DISTINCT FROM (OLD.id, OLD.household_id, OLD.kind, OLD.requested_by_member_id,
        OLD.member_id, OLD.account_id, OLD.created_at, OLD.expires_at) THEN
      RAISE EXCEPTION 'Only a consent request''s status changes' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'pending'
       OR (NEW.expires_at > now() AND (
             (NEW.status IN ('accepted', 'declined') AND NEW.member_id = fiscus_member())
             OR (NEW.status = 'withdrawn' AND NEW.requested_by_member_id = fiscus_member())))
       OR (NEW.status = 'expired' AND fiscus_is_system() AND NEW.expires_at <= now()) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Not yours to end this way' USING ERRCODE = '42501';
  END
  $$;
