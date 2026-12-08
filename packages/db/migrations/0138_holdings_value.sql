ALTER TYPE "public"."balance_source" ADD VALUE 'holdings';--> statement-breakpoint

-- An investment account entered by hand is valued from its holdings (#142): each day, what it
-- held at that day's prices, written as balance_snapshots(source = holdings), so net worth follows
-- the market. The worker revalues them daily, after the price refresh; it learns which households
-- to look at here.
CREATE FUNCTION fiscus_holding_households()
  RETURNS TABLE (household_id uuid, timezone text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT h.id, h.timezone FROM households h
    JOIN accounts a ON a.household_id = h.id
    JOIN holdings x ON x.account_id = a.id
    WHERE session_user = 'fiscus_worker' AND h.status = 'active'
      AND a.connection_id IS NULL AND a.history_copy_id IS NULL AND a.closed_at IS NULL
      AND a.type IN ('investment', 'crypto') AND x.source = 'manual'
    ORDER BY h.id
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_holding_households() OWNER TO fiscus_steward;
