ALTER TABLE "accounts" ADD COLUMN "address_enc" "bytea";--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "value_trend_bps" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_minor" bigint;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_low_minor" bigint;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_high_minor" bigint;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_provider" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_status" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "estimate_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_value_trend" CHECK ("accounts"."value_trend_bps" IS NULL OR "accounts"."value_trend_bps" BETWEEN -5000 AND 5000);--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_estimate_status" CHECK ("accounts"."estimate_status" IS NULL OR "accounts"."estimate_status" IN ('ok', 'not_found'));--> statement-breakpoint

-- Homes and cars valued by hand (#152, investments walkthrough §5, I13, I15). The worker carries a
-- trend forward each day, and asks the server's valuation provider about homes with an address
-- when they're due. It learns where to look here: ids only, never an address.
CREATE FUNCTION fiscus_trend_households()
  RETURNS TABLE (household_id uuid, timezone text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT h.id, h.timezone FROM households h JOIN accounts a ON a.household_id = h.id
    WHERE session_user = 'fiscus_worker' AND h.status = 'active'
      AND a.value_trend_bps IS NOT NULL AND a.balance_mode = 'value'
      AND a.connection_id IS NULL AND a.history_copy_id IS NULL AND a.closed_at IS NULL
    ORDER BY h.id
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_trend_households() OWNER TO fiscus_steward;
--> statement-breakpoint
CREATE FUNCTION fiscus_estimates_due(p_limit integer)
  RETURNS TABLE (household_id uuid, account_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT a.household_id, a.id FROM accounts a JOIN households h ON h.id = a.household_id
    WHERE session_user = 'fiscus_worker' AND h.status = 'active'
      AND a.address_enc IS NOT NULL AND a.estimate_due_at <= now()
      AND a.history_copy_id IS NULL AND a.closed_at IS NULL
    ORDER BY a.estimate_due_at
    LIMIT p_limit
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_estimates_due(integer) OWNER TO fiscus_steward;
