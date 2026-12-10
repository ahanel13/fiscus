-- Closed accounts are valued through the day they closed (#585), so a household whose only ones
-- entered by hand are closed is revalued too.
CREATE OR REPLACE FUNCTION fiscus_holding_households()
  RETURNS TABLE (household_id uuid, timezone text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT h.id, h.timezone FROM households h
    JOIN accounts a ON a.household_id = h.id
    JOIN holdings x ON x.account_id = a.id
    WHERE session_user = 'fiscus_worker' AND h.status = 'active'
      AND a.connection_id IS NULL AND a.history_copy_id IS NULL
      AND a.type IN ('investment', 'crypto') AND x.source = 'manual'
    ORDER BY h.id
  $$;
