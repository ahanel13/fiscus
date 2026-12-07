-- The read-only copy a departure takes (#257, ADR 0012 §Departures item 2, budgeting walkthrough
-- D38). Only its person sees it. The api makes it when a move starts, with its statement; the move
-- job (fiscus_maintenance) copies the accounts they could see into it. After that nobody changes
-- it: its person can delete the whole copy, never a part of it.

ALTER TABLE history_copies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE history_copies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY history_copies_select ON history_copies FOR SELECT USING (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND member_id = fiscus_member()
);
--> statement-breakpoint
-- Made with the move, as the new household's owner, for a move of their own that hasn't begun.
CREATE POLICY history_copies_insert ON history_copies FOR INSERT WITH CHECK (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND member_id = fiscus_member()
  AND EXISTS (SELECT 1 FROM member_moves m
              WHERE m.id = move_id AND m.household_id = history_copies.household_id
                AND m.member_id = fiscus_member() AND m.status = 'pending')
);
--> statement-breakpoint
CREATE POLICY history_copies_delete ON history_copies FOR DELETE USING (
  household_id = fiscus_household() AND (SELECT fiscus_context_valid())
  AND member_id = fiscus_member()
);
--> statement-breakpoint
CREATE TRIGGER history_copies_mark_write AFTER INSERT OR UPDATE OR DELETE ON history_copies
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint

-- Like every key that keeps a row in its parent's household, deferrable, so a copy can move on with
-- its person in one transaction (0122).
ALTER TABLE accounts ALTER CONSTRAINT "accounts_household_id_history_copy_id_history_copies_household_id_id_fk"
  DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE history_copies ALTER CONSTRAINT "history_copies_household_id_member_id_household_members_household_id_id_fk"
  DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint

-- Is it a copy's account, or a transaction on one? For the trigger below, whoever can see it.
CREATE FUNCTION fiscus_is_history_copy(p_account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM accounts a WHERE a.id = p_account AND a.history_copy_id IS NOT NULL)
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_is_history_copy(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint
CREATE FUNCTION fiscus_is_history_copy_transaction(p_transaction uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM transactions t JOIN accounts a ON a.id = t.account_id
                   WHERE t.id = p_transaction AND a.history_copy_id IS NOT NULL)
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_is_history_copy_transaction(uuid) OWNER TO fiscus_definer;
--> statement-breakpoint

-- Refuses any change to a copy, or to what's on it, from the services' own roles: the api
-- (fiscus_app) and the worker (fiscus_worker), for everyone, the copy's person included. The move
-- job writes it as fiscus_maintenance, and deleting a copy removes its accounts and everything on
-- them through their foreign keys, which run as the tables' owner. A definer function that
-- reassigns a category (merging one into another, 0065) keeps a copy's transactions pointing at a
-- category that exists, without changing anything else about them.
--
-- TG_ARGV[0] says what the row hangs from: 'self' (accounts), 'account' (an account_id column) or
-- 'transaction' (a transaction_id column).
CREATE FUNCTION fiscus_refuse_history_copy_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
  AS $$
DECLARE
  v_rows jsonb[];
  v_row jsonb;
  v_copy boolean;
BEGIN
  IF current_user NOT IN ('fiscus_app', 'fiscus_worker') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  v_rows := CASE TG_OP
    WHEN 'INSERT' THEN ARRAY[to_jsonb(NEW)]
    WHEN 'DELETE' THEN ARRAY[to_jsonb(OLD)]
    ELSE ARRAY[to_jsonb(OLD), to_jsonb(NEW)]
  END;
  FOREACH v_row IN ARRAY v_rows LOOP
    v_copy := CASE TG_ARGV[0]
      WHEN 'self' THEN v_row->>'history_copy_id' IS NOT NULL
      WHEN 'account' THEN fiscus_is_history_copy((v_row->>'account_id')::uuid)
      ELSE fiscus_is_history_copy_transaction((v_row->>'transaction_id')::uuid)
    END;
    IF v_copy THEN
      RAISE EXCEPTION 'A history copy is read-only'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'history_copy_read_only';
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
CREATE TRIGGER accounts_history_copy BEFORE INSERT OR UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_history_copy_change('self');
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['transactions', 'balance_snapshots', 'account_owners',
    'account_owner_periods', 'account_liabilities', 'goal_claims', 'recurring_series',
    'recurring_dismissals', 'funding_targets', 'sync_holds', 'import_batches'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_history_copy_change(''account'')',
      t || '_history_copy', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['transaction_tags', 'transaction_notes', 'transaction_attributions',
    'attribution_flags', 'goal_spends', 'settlements'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION fiscus_refuse_history_copy_change(''transaction'')',
      t || '_history_copy', t);
  END LOOP;
END $$;
