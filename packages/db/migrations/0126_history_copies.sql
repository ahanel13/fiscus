CREATE TABLE "history_copies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"move_id" uuid,
	"from_household_name" text NOT NULL,
	"as_of" date NOT NULL,
	"statement" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "history_copies_household_id_id" UNIQUE("household_id","id")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "history_copy_id" uuid;--> statement-breakpoint
ALTER TABLE "history_copies" ADD CONSTRAINT "history_copies_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "history_copies" ADD CONSTRAINT "history_copies_household_id_member_id_household_members_household_id_id_fk" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."household_members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "history_copies_household_id_member_id_index" ON "history_copies" USING btree ("household_id","member_id");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_household_id_history_copy_id_history_copies_household_id_id_fk" FOREIGN KEY ("household_id","history_copy_id") REFERENCES "public"."history_copies"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_history_copy_id_index" ON "accounts" USING btree ("history_copy_id") WHERE "accounts"."history_copy_id" IS NOT NULL;