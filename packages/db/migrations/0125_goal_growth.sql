ALTER TABLE "goals" ADD COLUMN "growth_bps" integer DEFAULT 500 NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_growth" CHECK ("goals"."growth_bps" BETWEEN 0 AND 3000);