ALTER TYPE "public"."goal_claim_reason" ADD VALUE 'spent';--> statement-breakpoint
ALTER TYPE "public"."goal_claim_reason" ADD VALUE 'returned';--> statement-breakpoint
CREATE TABLE "goal_spend_draws" (
	"transaction_id" uuid NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"percent_bps" integer,
	CONSTRAINT "goal_spend_draws_transaction_id_account_id_pk" PRIMARY KEY("transaction_id","account_id"),
	CONSTRAINT "goal_spend_draws_amount" CHECK ("goal_spend_draws"."amount_minor" > 0),
	CONSTRAINT "goal_spend_draws_percent" CHECK ("goal_spend_draws"."percent_bps" IS NULL OR "goal_spend_draws"."percent_bps" BETWEEN 1 AND 10000)
);
--> statement-breakpoint
CREATE TABLE "goal_spends" (
	"transaction_id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"goal_id" uuid NOT NULL,
	"covered_minor" bigint NOT NULL,
	"member_id" uuid,
	"rule_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goal_spends_covered" CHECK ("goal_spends"."covered_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "goal_claim_events" ADD COLUMN "transaction_id" uuid;--> statement-breakpoint
ALTER TABLE "goal_claim_events" ADD COLUMN "worth_minor" bigint;--> statement-breakpoint
ALTER TABLE "goal_spend_draws" ADD CONSTRAINT "goal_spend_draws_transaction_id_goal_spends_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."goal_spends"("transaction_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_spends" ADD CONSTRAINT "goal_spends_household_id_transaction_id_transactions_household_id_id_fk" FOREIGN KEY ("household_id","transaction_id") REFERENCES "public"."transactions"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_spends" ADD CONSTRAINT "goal_spends_household_id_goal_id_goals_household_id_id_fk" FOREIGN KEY ("household_id","goal_id") REFERENCES "public"."goals"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goal_spends_goal_id_index" ON "goal_spends" USING btree ("goal_id");