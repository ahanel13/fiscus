-- Coins are priced by hand or by their trades, never by the server's price provider (#146, I14):
-- a coin's ticker is a listed security's too ("BTC" is a bitcoin fund's), so its close would be
-- the wrong thing's. The daily refresh stops asking for them.
CREATE OR REPLACE FUNCTION fiscus_held_tickers() RETURNS TABLE (symbol text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT upper(s.ticker) FROM securities s JOIN holdings h ON h.security_id = s.id
    WHERE session_user = 'fiscus_worker' AND s.ticker IS NOT NULL
      AND s.type NOT IN ('cash', 'crypto') AND h.quantity <> 0
    ORDER BY 1
  $$;
