-- The bank an account is at, when its connection isn't one bank (#613): a SimpleFIN token covers
-- several. Null uses the connection's institution, as before.
ALTER TABLE "accounts" ADD COLUMN "institution_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_institution_id_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."institutions"("id") ON DELETE set null ON UPDATE no action;