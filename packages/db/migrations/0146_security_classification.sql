-- Allocation (#145, investments walkthrough §2, I7): the household's asset class and sector for a
-- security, over Fiscus's own list of common funds and its type. Both nullable: unset uses those.
CREATE TYPE "public"."asset_class" AS ENUM('us_stocks', 'intl_stocks', 'bonds', 'cash', 'real_estate', 'crypto', 'other');--> statement-breakpoint
ALTER TABLE "securities" ADD COLUMN "asset_class" "asset_class";--> statement-breakpoint
ALTER TABLE "securities" ADD COLUMN "sector" text;--> statement-breakpoint
ALTER TABLE "securities" ADD CONSTRAINT "securities_sector" CHECK ("securities"."sector" IS NULL OR length(btrim("securities"."sector")) BETWEEN 1 AND 60);