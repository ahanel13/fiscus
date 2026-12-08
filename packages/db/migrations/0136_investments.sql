CREATE TYPE "public"."investment_source" AS ENUM('provider', 'manual');--> statement-breakpoint
CREATE TYPE "public"."investment_transaction_type" AS ENUM('buy', 'sell', 'dividend', 'interest', 'split', 'fee', 'transfer_in', 'transfer_out', 'cash', 'other');--> statement-breakpoint
CREATE TYPE "public"."security_type" AS ENUM('stock', 'etf', 'mutual_fund', 'bond', 'cash', 'crypto', 'option', 'other');--> statement-breakpoint
CREATE TABLE "holdings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"security_id" uuid NOT NULL,
	"quantity" numeric(28, 10) NOT NULL,
	"cost_basis_minor" bigint,
	"price" numeric(28, 10),
	"price_as_of" date,
	"source" "investment_source" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "investment_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"security_id" uuid,
	"date" date NOT NULL,
	"type" "investment_transaction_type" NOT NULL,
	"quantity" numeric(28, 10),
	"price" numeric(28, 10),
	"amount_minor" bigint NOT NULL,
	"fees_minor" bigint DEFAULT 0 NOT NULL,
	"description" text,
	"source" "investment_source" NOT NULL,
	"provider_transaction_id" text,
	"created_by_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_transactions_security" CHECK ("investment_transactions"."security_id" IS NOT NULL OR "investment_transactions"."type" IN ('interest', 'fee', 'cash', 'other')),
	CONSTRAINT "investment_transactions_quantity" CHECK ("investment_transactions"."type" NOT IN ('buy', 'sell', 'split', 'transfer_in', 'transfer_out') OR "investment_transactions"."quantity" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "lots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"security_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"acquired_on" date NOT NULL,
	"quantity" numeric(28, 10) NOT NULL,
	"remaining" numeric(28, 10) NOT NULL,
	"cost_minor" bigint,
	CONSTRAINT "lots_remaining" CHECK ("lots"."remaining" >= 0 AND "lots"."remaining" <= "lots"."quantity")
);
--> statement-breakpoint
CREATE TABLE "securities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"ticker" text,
	"name" text NOT NULL,
	"type" "security_type" NOT NULL,
	"currency" text NOT NULL,
	"provider_security_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "securities_household_id_id" UNIQUE("household_id","id"),
	CONSTRAINT "securities_name" CHECK (length(btrim("securities"."name")) BETWEEN 1 AND 200),
	CONSTRAINT "securities_ticker" CHECK ("securities"."ticker" IS NULL OR length(btrim("securities"."ticker")) BETWEEN 1 AND 20),
	CONSTRAINT "securities_currency" CHECK ("securities"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_household_id_account_id_accounts_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."accounts"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_household_id_security_id_securities_household_id_id_fk" FOREIGN KEY ("household_id","security_id") REFERENCES "public"."securities"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_household_id_account_id_accounts_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."accounts"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_household_id_security_id_securities_household_id_id_fk" FOREIGN KEY ("household_id","security_id") REFERENCES "public"."securities"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_household_id_created_by_member_id_household_members_household_id_id_fk" FOREIGN KEY ("household_id","created_by_member_id") REFERENCES "public"."household_members"("household_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_household_id_account_id_accounts_household_id_id_fk" FOREIGN KEY ("household_id","account_id") REFERENCES "public"."accounts"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_household_id_security_id_securities_household_id_id_fk" FOREIGN KEY ("household_id","security_id") REFERENCES "public"."securities"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_transaction_id_investment_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."investment_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "securities" ADD CONSTRAINT "securities_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "holdings_account_security" ON "holdings" USING btree ("account_id","security_id");--> statement-breakpoint
CREATE INDEX "holdings_household_id_security_id_index" ON "holdings" USING btree ("household_id","security_id");--> statement-breakpoint
CREATE UNIQUE INDEX "investment_transactions_provider" ON "investment_transactions" USING btree ("account_id","provider_transaction_id") WHERE "investment_transactions"."provider_transaction_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "investment_transactions_account_id_date_index" ON "investment_transactions" USING btree ("account_id","date");--> statement-breakpoint
CREATE INDEX "lots_account_id_security_id_index" ON "lots" USING btree ("account_id","security_id");--> statement-breakpoint
CREATE UNIQUE INDEX "securities_provider" ON "securities" USING btree ("household_id","provider_security_id") WHERE "securities"."provider_security_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "securities_ticker" ON "securities" USING btree ("household_id",upper("ticker")) WHERE "securities"."ticker" IS NOT NULL AND "securities"."provider_security_id" IS NULL;--> statement-breakpoint

-- Investments, step 1 (#142, investments walkthrough I9): holdings, lots and investment
-- transactions follow their account, as transactions do: seen at view-only access or more (a
-- balance-only account shows its value, never what's in it), changed by its owners. Securities
-- are the household's.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['securities', 'holdings', 'investment_transactions', 'lots'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write()', t || '_mark_write', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['holdings', 'investment_transactions', 'lots'] LOOP
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (
      household_id = fiscus_household() AND (SELECT fiscus_context_valid())
      AND account_id IN (SELECT account_id FROM fiscus_account_access()
                         WHERE level IN (''owner'', ''full'', ''view_only'')))', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (
      household_id = fiscus_household() AND (SELECT fiscus_context_valid())
      AND account_id IN (SELECT account_id FROM fiscus_account_access() WHERE level = ''owner''))',
      t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE
      USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
        AND account_id IN (SELECT account_id FROM fiscus_account_access() WHERE level = ''owner''))
      WITH CHECK (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
        AND account_id IN (SELECT account_id FROM fiscus_account_access() WHERE level = ''owner''))',
      t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE USING (
      household_id = fiscus_household() AND (SELECT fiscus_context_valid())
      AND account_id IN (SELECT account_id FROM fiscus_account_access() WHERE level = ''owner''))',
      t || '_delete', t);
    -- A read-only copy a departure took is read-only here too (0127).
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_history_copy_change(''account'')',
      t || '_history_copy', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE POLICY securities_select ON securities FOR SELECT USING (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
);
--> statement-breakpoint
CREATE POLICY securities_insert ON securities FOR INSERT WITH CHECK (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
);
--> statement-breakpoint
CREATE POLICY securities_update ON securities FOR UPDATE
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid()))
  WITH CHECK (household_id = fiscus_household() AND (SELECT fiscus_context_valid()));
--> statement-breakpoint
-- Like every key that keeps a row in its parent's household, deferrable, so a move can carry an
-- account and everything under it in one transaction (0122).
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname, cls.relname FROM pg_constraint con JOIN pg_class cls ON cls.oid = con.conrelid
    WHERE con.contype = 'f' AND cls.relname IN ('holdings', 'investment_transactions', 'lots')
      AND array_length(con.conkey, 1) = 2
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE',
      c.relname, c.conname);
  END LOOP;
END $$;
