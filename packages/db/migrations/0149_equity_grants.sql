-- Equity compensation (#149, investments walkthrough §4, I10, I11): grants entered by hand, each its
-- holder's. Row-level security below: the household's, seen by its holder, and by the household
-- only when shared; changed only by its holder.
CREATE TYPE "public"."equity_grant_type" AS ENUM('rsu', 'iso', 'nso', 'rsa', 'espp');--> statement-breakpoint
CREATE TYPE "public"."vest_frequency" AS ENUM('monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TABLE "equity_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"type" "equity_grant_type" NOT NULL,
	"company" text NOT NULL,
	"ticker" text,
	"shares" numeric(28, 10) NOT NULL,
	"grant_date" date NOT NULL,
	"strike_price" numeric(28, 10),
	"price" numeric(28, 10),
	"currency" text NOT NULL,
	"vest_start" date NOT NULL,
	"cliff_months" smallint DEFAULT 0 NOT NULL,
	"vest_months" smallint NOT NULL,
	"frequency" "vest_frequency" NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "equity_grants_company" CHECK (length(btrim("equity_grants"."company")) BETWEEN 1 AND 120),
	CONSTRAINT "equity_grants_ticker" CHECK ("equity_grants"."ticker" IS NULL OR length(btrim("equity_grants"."ticker")) BETWEEN 1 AND 20),
	CONSTRAINT "equity_grants_shares" CHECK ("equity_grants"."shares" > 0),
	CONSTRAINT "equity_grants_prices" CHECK (coalesce("equity_grants"."strike_price", 0) >= 0 AND coalesce("equity_grants"."price", 0) >= 0),
	CONSTRAINT "equity_grants_currency" CHECK ("equity_grants"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "equity_grants_schedule" CHECK ("equity_grants"."vest_months" BETWEEN 1 AND 240 AND "equity_grants"."cliff_months" BETWEEN 0 AND "equity_grants"."vest_months")
);
--> statement-breakpoint
ALTER TABLE "equity_grants" ADD CONSTRAINT "equity_grants_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equity_grants" ADD CONSTRAINT "equity_grants_household_id_member_id_household_members_household_id_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."household_members"("household_id","id") ON DELETE cascade ON UPDATE no action DEFERRABLE INITIALLY IMMEDIATE;--> statement-breakpoint
CREATE INDEX "equity_grants_household_id_member_id_index" ON "equity_grants" USING btree ("household_id","member_id");--> statement-breakpoint
ALTER TABLE equity_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE equity_grants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY equity_grants_household ON equity_grants FOR ALL
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid()))
  WITH CHECK (household_id = fiscus_household() AND (SELECT fiscus_context_valid()));
--> statement-breakpoint
-- Seen by its holder, or by everyone when shared.
CREATE POLICY equity_grants_seen ON equity_grants AS RESTRICTIVE FOR SELECT
  USING (member_id = fiscus_member() OR shared OR (SELECT fiscus_is_system()));
--> statement-breakpoint
-- Changed only by its holder.
CREATE POLICY equity_grants_insert ON equity_grants AS RESTRICTIVE FOR INSERT
  WITH CHECK (member_id = fiscus_member() OR (SELECT fiscus_is_system()));
--> statement-breakpoint
CREATE POLICY equity_grants_update ON equity_grants AS RESTRICTIVE FOR UPDATE
  USING (member_id = fiscus_member() OR (SELECT fiscus_is_system()))
  WITH CHECK (member_id = fiscus_member() OR (SELECT fiscus_is_system()));
--> statement-breakpoint
CREATE POLICY equity_grants_delete ON equity_grants AS RESTRICTIVE FOR DELETE
  USING (member_id = fiscus_member() OR (SELECT fiscus_is_system()));
--> statement-breakpoint
CREATE TRIGGER equity_grants_mark_write AFTER INSERT OR UPDATE OR DELETE ON equity_grants
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint
-- A member's grants go when they leave, as their goals do (0088): the move job has taken them to
-- their new household first, when they moved.
GRANT SELECT, DELETE ON equity_grants TO fiscus_steward;
--> statement-breakpoint
CREATE FUNCTION fiscus_delete_member_equity() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  DELETE FROM equity_grants WHERE household_id = NEW.household_id AND member_id = NEW.id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fiscus_delete_member_equity() OWNER TO fiscus_steward;
--> statement-breakpoint
CREATE TRIGGER household_members_delete_equity AFTER UPDATE OF left_at ON household_members
  FOR EACH ROW WHEN (OLD.left_at IS NULL AND NEW.left_at IS NOT NULL)
  EXECUTE FUNCTION fiscus_delete_member_equity();
