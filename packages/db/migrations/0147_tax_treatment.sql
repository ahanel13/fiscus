-- How an account is taxed (#169, ADR 0010 §2): set in its settings; null until then, when it's
-- guessed from its type and name. Allocation groups by it (#145); the planning engine (M8) uses it.
CREATE TYPE "public"."tax_treatment" AS ENUM('taxable', 'traditional', 'roth', 'hsa', 'pension', 'cash', 'property', 'debt');--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "tax_treatment" "tax_treatment";