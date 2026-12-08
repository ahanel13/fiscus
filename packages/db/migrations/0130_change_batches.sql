CREATE TYPE "public"."change_batch_item_kind" AS ENUM('updated', 'created');--> statement-breakpoint
CREATE TABLE "change_batch_items" (
	"batch_id" uuid NOT NULL,
	"household_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"kind" "change_batch_item_kind" NOT NULL,
	"before" jsonb,
	"version_after" integer NOT NULL,
	CONSTRAINT "change_batch_items_batch_id_transaction_id_pk" PRIMARY KEY("batch_id","transaction_id")
);
--> statement-breakpoint
CREATE TABLE "change_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"access_token_id" uuid,
	"tool" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reverted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "change_batch_items" ADD CONSTRAINT "change_batch_items_batch_id_change_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."change_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_batches" ADD CONSTRAINT "change_batches_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_batches" ADD CONSTRAINT "change_batches_household_id_member_id_household_members_household_id_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."household_members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_batch_items_transaction_id_index" ON "change_batch_items" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "change_batches_household_id_member_id_created_at_index" ON "change_batches" USING btree ("household_id","member_id","created_at");