CREATE TABLE "prices" (
	"symbol" text NOT NULL,
	"as_of" date NOT NULL,
	"close" numeric(28, 10) NOT NULL,
	"currency" text,
	"provider" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prices_symbol" CHECK ("prices"."symbol" = upper("prices"."symbol") AND length("prices"."symbol") BETWEEN 1 AND 20),
	CONSTRAINT "prices_close" CHECK ("prices"."close" >= 0)
);
--> statement-breakpoint
ALTER TABLE "securities" ADD COLUMN "manual_price" numeric(28, 10);--> statement-breakpoint
ALTER TABLE "securities" ADD COLUMN "manual_price_as_of" date;--> statement-breakpoint
CREATE UNIQUE INDEX "prices_symbol_as_of" ON "prices" USING btree ("symbol","as_of");--> statement-breakpoint

-- Daily prices (#143, investments walkthrough I16). Not any household's, so no row-level security:
-- tickers and closing prices are public. Everyone reads them; only the worker writes them, through
-- fiscus_record_prices(), and it learns what to fetch from fiscus_held_tickers(): tickers only,
-- never which household holds them.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON prices FROM fiscus_app, fiscus_maintenance;
--> statement-breakpoint
GRANT SELECT, INSERT ON prices TO fiscus_steward;
--> statement-breakpoint
GRANT UPDATE (close, currency, provider, fetched_at) ON prices TO fiscus_steward;
--> statement-breakpoint
GRANT SELECT ON securities, holdings TO fiscus_steward;
--> statement-breakpoint
CREATE FUNCTION fiscus_held_tickers() RETURNS TABLE (symbol text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT upper(s.ticker) FROM securities s JOIN holdings h ON h.security_id = s.id
    WHERE session_user = 'fiscus_worker' AND s.ticker IS NOT NULL AND s.type <> 'cash'
      AND h.quantity <> 0
    ORDER BY 1
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_held_tickers() OWNER TO fiscus_steward;
--> statement-breakpoint
-- p_prices: [{ "symbol", "asOf", "close", "currency" }]. A day's price fetched again replaces it.
CREATE FUNCTION fiscus_record_prices(p_prices jsonb, p_provider text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_count integer;
  BEGIN
    IF session_user <> 'fiscus_worker' THEN
      RAISE EXCEPTION 'fiscus_record_prices is the worker''s' USING ERRCODE = '42501';
    END IF;
    INSERT INTO prices (symbol, as_of, close, currency, provider)
      SELECT upper(x->>'symbol'), (x->>'asOf')::date, (x->>'close')::numeric, x->>'currency', p_provider
      FROM jsonb_array_elements(p_prices) x
    ON CONFLICT (symbol, as_of) DO UPDATE
      SET close = EXCLUDED.close, currency = EXCLUDED.currency, provider = EXCLUDED.provider,
          fetched_at = now();
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_record_prices(jsonb, text) OWNER TO fiscus_steward;
