CREATE TABLE "symbol_directory" (
	"symbol" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "symbol_directory_symbol" CHECK ("symbol_directory"."symbol" = upper("symbol_directory"."symbol") AND length("symbol_directory"."symbol") BETWEEN 1 AND 20),
	CONSTRAINT "symbol_directory_name" CHECK (length("symbol_directory"."name") BETWEEN 1 AND 300),
	CONSTRAINT "symbol_directory_kind" CHECK ("symbol_directory"."kind" IN ('stock', 'etf', 'fund', 'other')),
	CONSTRAINT "symbol_directory_source" CHECK ("symbol_directory"."source" IN ('nasdaq', 'finnhub'))
);
--> statement-breakpoint

-- Symbols to suggest while typing a ticker (#142). Not any household's, so no row-level security:
-- US-listed symbols and their public names. Everyone reads them; the worker loads Nasdaq's
-- directory through fiscus_record_symbols(), and the api keeps what Finnhub's search found
-- through fiscus_remember_symbols(), never over Nasdaq's.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON symbol_directory FROM fiscus_app, fiscus_maintenance;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON symbol_directory TO fiscus_steward;
--> statement-breakpoint
GRANT UPDATE (name, kind, source, updated_at) ON symbol_directory TO fiscus_steward;
--> statement-breakpoint
-- p_symbols: [{ "symbol", "name", "kind" }], the whole directory: what's no longer in it goes.
CREATE FUNCTION fiscus_record_symbols(p_symbols jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_count integer;
  BEGIN
    IF session_user <> 'fiscus_worker' THEN
      RAISE EXCEPTION 'fiscus_record_symbols is the worker''s' USING ERRCODE = '42501';
    END IF;
    INSERT INTO symbol_directory (symbol, name, kind, source)
      SELECT DISTINCT ON (upper(x->>'symbol')) upper(x->>'symbol'), left(x->>'name', 300),
             x->>'kind', 'nasdaq'
      FROM jsonb_array_elements(p_symbols) x
    ON CONFLICT (symbol) DO UPDATE
      SET name = EXCLUDED.name, kind = EXCLUDED.kind, source = 'nasdaq', updated_at = now();
    GET DIAGNOSTICS v_count = ROW_COUNT;
    DELETE FROM symbol_directory d WHERE d.source = 'nasdaq' AND d.symbol NOT IN (
      SELECT upper(x->>'symbol') FROM jsonb_array_elements(p_symbols) x);
    RETURN v_count;
  END
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_record_symbols(jsonb) OWNER TO fiscus_steward;
--> statement-breakpoint
-- p_symbols: [{ "symbol", "name", "kind" }] from Finnhub's search, at most 50; kept unless
-- Nasdaq's directory already has the symbol.
CREATE FUNCTION fiscus_remember_symbols(p_symbols jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_count integer;
  BEGIN
    IF session_user <> 'fiscus_app' THEN
      RAISE EXCEPTION 'fiscus_remember_symbols is the api''s' USING ERRCODE = '42501';
    END IF;
    IF jsonb_array_length(p_symbols) > 50 THEN
      RAISE EXCEPTION 'at most 50 symbols' USING ERRCODE = '22023';
    END IF;
    INSERT INTO symbol_directory (symbol, name, kind, source)
      SELECT DISTINCT ON (upper(x->>'symbol')) upper(x->>'symbol'), left(x->>'name', 300),
             x->>'kind', 'finnhub'
      FROM jsonb_array_elements(p_symbols) x
    ON CONFLICT (symbol) DO UPDATE
      SET name = EXCLUDED.name, kind = EXCLUDED.kind, updated_at = now()
      WHERE symbol_directory.source = 'finnhub';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_remember_symbols(jsonb) OWNER TO fiscus_steward;
