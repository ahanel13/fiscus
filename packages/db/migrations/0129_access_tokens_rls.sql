-- Personal access tokens (#26, permissions TOK-01–03, assistant walkthrough A3). A member sees and
-- revokes their own; a household's owners see everyone's (never a token, only its hash is kept)
-- and revoke them. A viewer makes read tokens only. Nothing else about a token changes.

ALTER TABLE access_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE access_tokens FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE FUNCTION fiscus_is_household_owner() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM household_members m
                   WHERE m.id = fiscus_member() AND m.household_id = fiscus_household()
                     AND m.left_at IS NULL AND m.role = 'owner')
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_is_household_owner() OWNER TO fiscus_definer;
--> statement-breakpoint
CREATE POLICY access_tokens_select ON access_tokens FOR SELECT USING (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND (member_id = fiscus_member() OR (SELECT fiscus_is_household_owner()))
);
--> statement-breakpoint
CREATE POLICY access_tokens_insert ON access_tokens FOR INSERT WITH CHECK (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND member_id = fiscus_member() AND user_id = fiscus_user()
  AND revoked_at IS NULL AND last_used_at IS NULL
  AND (scope = 'read' OR EXISTS (SELECT 1 FROM household_members m
                                 WHERE m.id = fiscus_member() AND m.role <> 'viewer'))
);
--> statement-breakpoint
CREATE POLICY access_tokens_update ON access_tokens FOR UPDATE
  USING (
    household_id = fiscus_household() AND (SELECT fiscus_context_valid())
    AND (member_id = fiscus_member() OR (SELECT fiscus_is_household_owner()))
  )
  WITH CHECK (revoked_at IS NOT NULL AND revoked_by_member_id = fiscus_member());
--> statement-breakpoint
-- Revoking is the only change: the app may set those two columns and nothing else.
REVOKE UPDATE ON access_tokens FROM fiscus_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by_member_id) ON access_tokens TO fiscus_app;
--> statement-breakpoint
CREATE TRIGGER access_tokens_mark_write AFTER INSERT OR UPDATE OR DELETE ON access_tokens
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint

-- The token a request carries, by its hash, before there's a household context: whose it is,
-- where, and what it may do. Only a live one: not revoked or expired, its member still in the
-- household with the same login, the household active and the login not disabled. Notes when it
-- was used, to the minute.
CREATE FUNCTION fiscus_resolve_access_token(p_hash bytea)
  RETURNS TABLE (token_id uuid, household_id uuid, member_id uuid, user_id uuid,
                 role member_role, scope access_token_scope, currency text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT t.id INTO v_id
    FROM access_tokens t
    JOIN household_members m ON m.id = t.member_id AND m.household_id = t.household_id
    JOIN households h ON h.id = t.household_id
    JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = p_hash AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > now())
      AND m.left_at IS NULL AND m.user_id = t.user_id
      AND h.status = 'active' AND u.disabled_at IS NULL;
  IF v_id IS NULL THEN
    RETURN;
  END IF;
  UPDATE access_tokens t SET last_used_at = date_trunc('minute', now())
    WHERE t.id = v_id
      AND (t.last_used_at IS NULL OR t.last_used_at < date_trunc('minute', now()));
  RETURN QUERY
    SELECT t.id, t.household_id, t.member_id, t.user_id, m.role, t.scope, h.base_currency::text
    FROM access_tokens t JOIN household_members m ON m.id = t.member_id
    JOIN households h ON h.id = t.household_id
    WHERE t.id = v_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fiscus_resolve_access_token(bytea) OWNER TO fiscus_definer;
--> statement-breakpoint
GRANT SELECT, UPDATE (last_used_at) ON access_tokens TO fiscus_definer;
--> statement-breakpoint

-- Like every key that keeps a row in its parent's household, deferrable (0122).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS tbl
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.conrelid = 'access_tokens'::regclass AND NOT c.condeferrable
      AND cardinality(c.conkey) > 1
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', r.tbl, r.conname);
  END LOOP;
END $$;
