-- Spending from a goal (#139; goals and budgets G6, G14, goals walkthrough §7, G20). A purchase paid
-- from a savings goal lowers its claims by what it cost: bank accounts before investments, the
-- largest claim first, or the accounts the person chose first. What the claims can't cover counts as
-- ordinary spending. Unlinking it, deleting it or splitting it gives back what it took, as far as
-- each account has free (G3).
--
-- Lowering a claim on someone else's account is otherwise its owners' alone (G7, 0088). Paying for a
-- purchase from a goal is a different act: whoever may categorize the purchase and sees the goal
-- can, so these definer functions do it, and nothing else writes goal_spends or goal_spend_draws.
-- They answer only for the caller's household, and never more than the purchase cost.

-- Who sees a spend: whoever sees its goal (G15), as its claims.
ALTER TABLE goal_spends ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE goal_spends FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY goal_spends_select ON goal_spends FOR SELECT
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
    AND EXISTS (SELECT 1 FROM goals g WHERE g.id = goal_id));
--> statement-breakpoint
CREATE TRIGGER goal_spends_mark_write AFTER INSERT OR UPDATE OR DELETE ON goal_spends
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint
ALTER TABLE goal_spend_draws ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE goal_spend_draws FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY goal_spend_draws_select ON goal_spend_draws FOR SELECT
  USING (household_id = fiscus_household() AND (SELECT fiscus_context_valid())
    AND EXISTS (SELECT 1 FROM goal_spends s WHERE s.transaction_id = goal_spend_draws.transaction_id));
--> statement-breakpoint
CREATE TRIGGER goal_spend_draws_mark_write AFTER INSERT OR UPDATE OR DELETE ON goal_spend_draws
  FOR EACH ROW EXECUTE FUNCTION fiscus_mark_household_write();
--> statement-breakpoint

-- Only what spending and giving back change: a claim's amount or percentage, a spend's cover.
GRANT SELECT, INSERT, DELETE ON goal_claims, goal_spends, goal_spend_draws TO fiscus_steward;
--> statement-breakpoint
GRANT UPDATE (amount_minor, percent_bps, updated_at) ON goal_claims TO fiscus_steward;
--> statement-breakpoint
GRANT UPDATE (covered_minor) ON goal_spends TO fiscus_steward;
--> statement-breakpoint
GRANT SELECT, INSERT ON goal_claim_events TO fiscus_steward;
--> statement-breakpoint
GRANT SELECT ON goals, accounts, balance_snapshots, transactions, transaction_attributions,
  categories, category_groups, household_members, account_owners, account_owner_periods
  TO fiscus_steward;
--> statement-breakpoint

-- Gives back what a purchase took from its goal's claims, and forgets the spend. Each account gets
-- back no more than it has free now (G3): money spent since isn't there to claim. A goal put away
-- gets nothing back, as its claims have ended. Called only by the functions below.
CREATE FUNCTION fiscus_goal_spend_release(p_transaction uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
DECLARE
  s goal_spends%ROWTYPE;
  d goal_spend_draws%ROWTYPE;
  c goal_claims%ROWTYPE;
  had boolean;
  balance bigint;
  fixed bigint;
  pct integer;
  back bigint;
  back_bps integer;
  after_amount bigint;
  after_bps integer;
BEGIN
  SELECT * INTO s FROM goal_spends WHERE transaction_id = p_transaction FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM goals g WHERE g.id = s.goal_id AND g.archived_at IS NULL) THEN
    FOR d IN SELECT * FROM goal_spend_draws WHERE transaction_id = p_transaction
             ORDER BY account_id LOOP
      CONTINUE WHEN NOT EXISTS (
        SELECT 1 FROM accounts a WHERE a.id = d.account_id AND a.closed_at IS NULL
          AND a.type IN ('depository', 'investment'));
      PERFORM 1 FROM goal_claims WHERE account_id = d.account_id FOR UPDATE;
      balance := greatest(coalesce((SELECT b.balance_minor FROM balance_snapshots b
                                    WHERE b.account_id = d.account_id
                                    ORDER BY b.as_of DESC LIMIT 1), 0), 0);
      SELECT coalesce(sum(amount_minor), 0), coalesce(sum(percent_bps), 0) INTO fixed, pct
      FROM goal_claims WHERE account_id = d.account_id;
      SELECT * INTO c FROM goal_claims WHERE goal_id = s.goal_id AND account_id = d.account_id;
      had := FOUND;
      IF d.percent_bps IS NULL THEN
        -- A fixed amount, back on the fixed claim (made again if it went to nothing).
        CONTINUE WHEN had AND c.amount_minor IS NULL;
        back := least(d.amount_minor,
                      greatest(balance - least(balance, fixed + floor(balance * pct / 10000.0)), 0));
        CONTINUE WHEN back <= 0;
        after_amount := coalesce(c.amount_minor, 0) + back;
        after_bps := NULL;
      ELSE
        -- Basis points, back on the percentage claim, never past the whole balance.
        CONTINUE WHEN had AND c.percent_bps IS NULL;
        back_bps := least(d.percent_bps, 10000 - pct);
        CONTINUE WHEN back_bps <= 0;
        after_amount := NULL;
        after_bps := coalesce(c.percent_bps, 0) + back_bps;
      END IF;
      IF had THEN
        UPDATE goal_claims SET amount_minor = after_amount, percent_bps = after_bps,
          updated_at = now()
        WHERE id = c.id;
      ELSE
        INSERT INTO goal_claims (id, household_id, goal_id, account_id, amount_minor, percent_bps)
        VALUES (uuidv7(), s.household_id, s.goal_id, d.account_id, after_amount, after_bps);
      END IF;
      INSERT INTO goal_claim_events (id, household_id, goal_id, account_id, reason, member_id,
        amount_before_minor, amount_after_minor, percent_before_bps, percent_after_bps,
        transaction_id, worth_minor, at)
      VALUES (uuidv7(), s.household_id, s.goal_id, d.account_id, 'returned', fiscus_member(),
        CASE WHEN had THEN c.amount_minor END, after_amount,
        CASE WHEN had THEN c.percent_bps END, after_bps, p_transaction,
        CASE WHEN d.percent_bps IS NULL THEN back
             ELSE floor(d.amount_minor * back_bps::numeric / d.percent_bps)::bigint END,
        clock_timestamp());
    END LOOP;
  END IF;
  DELETE FROM goal_spends WHERE transaction_id = p_transaction;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fiscus_goal_spend_release(uuid) OWNER TO fiscus_steward;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION fiscus_goal_spend_release(uuid) FROM PUBLIC;
--> statement-breakpoint

-- Whether the caller may say what a purchase was paid from: they may categorize it (its account's
-- owners and those it's shared with in full, never a viewer), or it's the worker acting for the
-- household.
CREATE FUNCTION fiscus_goal_spend_allowed(p_transaction uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT fiscus_context_valid() AND EXISTS (
      SELECT 1 FROM transactions t
      WHERE t.id = p_transaction AND t.household_id = fiscus_household()
        AND (fiscus_is_system() OR (
          EXISTS (SELECT 1 FROM household_members m
                  WHERE m.id = fiscus_member() AND m.left_at IS NULL AND m.role <> 'viewer')
          AND t.account_id IN (SELECT x.account_id FROM fiscus_account_access() x
                               WHERE x.level IN ('owner', 'full')))))
  $$;
--> statement-breakpoint
ALTER FUNCTION fiscus_goal_spend_allowed(uuid) OWNER TO fiscus_steward;
--> statement-breakpoint

-- Pays a purchase from a savings goal (G6, G20): replaces any goal it was paid from before, and
-- returns what the goal covered. `p_accounts` are the accounts to take it from first, in order;
-- the rest follow, bank accounts before investments, the largest claim first. A goal of your own
-- pays only for what's yours alone (G15). `p_rule` is the rule that did it, if one did.
CREATE FUNCTION fiscus_spend_from_goal(p_transaction uuid, p_goal uuid, p_accounts uuid[],
                                       p_rule uuid)
  RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
DECLARE
  t transactions%ROWTYPE;
  g goals%ROWTYPE;
  c record;
  need bigint;
  took bigint;
  covered bigint := 0;
  taken_bps integer;
  after_amount bigint;
  after_bps integer;
BEGIN
  IF NOT fiscus_goal_spend_allowed(p_transaction) THEN
    RAISE EXCEPTION 'Not yours to pay from a goal' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO t FROM transactions
  WHERE id = p_transaction AND household_id = fiscus_household() AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such transaction' USING ERRCODE = 'P0002';
  END IF;
  IF t.amount_minor >= 0 OR t.has_splits OR t.transfer_group_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM categories cat JOIN category_groups cg ON cg.id = cat.group_id
                WHERE cat.id = t.category_id AND cg.kind = 'transfer') THEN
    RAISE EXCEPTION 'Only a purchase is paid from a goal'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'goal_spends_purchase';
  END IF;
  SELECT * INTO g FROM goals
  WHERE id = p_goal AND household_id = fiscus_household()
    AND (member_id IS NULL OR member_id = fiscus_member() OR fiscus_is_system());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such goal' USING ERRCODE = 'P0002';
  END IF;
  IF g.kind <> 'save' THEN
    RAISE EXCEPTION 'Only a savings goal pays for purchases'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'goal_spends_savings';
  END IF;
  IF g.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This goal is put away'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'goal_spends_archived';
  END IF;
  IF g.member_id IS NOT NULL AND coalesce(
       (SELECT array_agg(a.member_id) FROM transaction_attributions a
        WHERE a.transaction_id = t.id),
       (SELECT array_agg(o.member_id) FROM fiscus_owners_on(t.account_id, t.effective_date) o))
     IS DISTINCT FROM ARRAY[g.member_id] THEN
    RAISE EXCEPTION 'A goal of your own pays only for what''s yours alone'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'goal_spends_own';
  END IF;

  PERFORM fiscus_goal_spend_release(p_transaction);
  INSERT INTO goal_spends (transaction_id, household_id, goal_id, covered_minor, member_id, rule_id)
  VALUES (p_transaction, t.household_id, p_goal, 0, fiscus_member(), p_rule);

  need := -t.amount_minor;
  FOR c IN
    SELECT gc.id, gc.account_id, gc.amount_minor, gc.percent_bps, v.value_minor
    FROM goal_claims gc
    JOIN fiscus_goal_claim_values() v ON v.claim_id = gc.id
    JOIN accounts a ON a.id = gc.account_id
    WHERE gc.goal_id = p_goal
    ORDER BY array_position(p_accounts, gc.account_id) NULLS LAST,
      (a.type = 'depository') DESC, v.value_minor DESC, gc.account_id
    FOR UPDATE OF gc
  LOOP
    EXIT WHEN need <= 0;
    CONTINUE WHEN c.value_minor <= 0;
    took := least(need, c.value_minor);
    IF c.amount_minor IS NOT NULL THEN
      took := least(took, c.amount_minor);
      taken_bps := NULL;
      after_amount := c.amount_minor - took;
      after_bps := NULL;
    ELSE
      -- A percentage gives up the share of itself that the purchase is of its worth.
      taken_bps := least(c.percent_bps,
                         ceil(c.percent_bps::numeric * took / c.value_minor)::integer);
      after_amount := NULL;
      after_bps := c.percent_bps - taken_bps;
    END IF;
    IF coalesce(after_amount, after_bps) = 0 THEN
      DELETE FROM goal_claims WHERE id = c.id;
      after_amount := NULL;
      after_bps := NULL;
    ELSE
      UPDATE goal_claims SET amount_minor = after_amount, percent_bps = after_bps,
        updated_at = now()
      WHERE id = c.id;
    END IF;
    INSERT INTO goal_claim_events (id, household_id, goal_id, account_id, reason, member_id,
      amount_before_minor, amount_after_minor, percent_before_bps, percent_after_bps,
      transaction_id, worth_minor, at)
    VALUES (uuidv7(), t.household_id, p_goal, c.account_id, 'spent', fiscus_member(),
      c.amount_minor, after_amount, c.percent_bps, after_bps, p_transaction, took,
      clock_timestamp());
    INSERT INTO goal_spend_draws (transaction_id, household_id, account_id, amount_minor,
      percent_bps)
    VALUES (p_transaction, t.household_id, c.account_id, took, taken_bps);
    need := need - took;
    covered := covered + took;
  END LOOP;
  UPDATE goal_spends SET covered_minor = covered WHERE transaction_id = p_transaction;
  RETURN covered;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fiscus_spend_from_goal(uuid, uuid, uuid[], uuid) OWNER TO fiscus_steward;
--> statement-breakpoint

-- No longer paid from a goal: its claims get back what it took (as far as there's room). Whoever
-- may categorize it and sees the goal can; false when there was nothing to undo.
CREATE FUNCTION fiscus_goal_spend_undo(p_transaction uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  IF NOT fiscus_goal_spend_allowed(p_transaction) THEN
    RAISE EXCEPTION 'Not yours to change' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM goal_spends s JOIN goals g ON g.id = s.goal_id
    WHERE s.transaction_id = p_transaction AND s.household_id = fiscus_household()
      AND (g.member_id IS NULL OR g.member_id = fiscus_member() OR fiscus_is_system())
  ) THEN
    RETURN false;
  END IF;
  PERFORM fiscus_goal_spend_release(p_transaction);
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fiscus_goal_spend_undo(uuid) OWNER TO fiscus_steward;
--> statement-breakpoint

-- A purchase deleted (by a person, or by its bank), or split into parts, is no longer paid from a
-- goal: what it took goes back, whoever did it.
CREATE FUNCTION fiscus_goal_spend_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  PERFORM fiscus_goal_spend_release(NEW.id);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION fiscus_goal_spend_gone() OWNER TO fiscus_steward;
--> statement-breakpoint
CREATE TRIGGER transactions_goal_spend_gone AFTER UPDATE OF deleted_at, has_splits ON transactions
  FOR EACH ROW
  WHEN ((OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
        OR (NOT OLD.has_splits AND NEW.has_splits))
  EXECUTE FUNCTION fiscus_goal_spend_gone();
--> statement-breakpoint

-- Contributions (#133, 0117) count claims growing with new money. A claim lowered by a purchase,
-- and given back when it stops being one, isn't anyone putting in less: those changes are left out.
CREATE OR REPLACE FUNCTION fiscus_goal_contributions(p_goal uuid)
  RETURNS TABLE (month text, member_id uuid, amount_minor bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    WITH goal AS (
      -- A savings goal the caller sees: the household's, or their own (G15).
      SELECT g.id, g.household_id, h.base_currency, h.budget_month_start_day AS start_day,
        h.date_basis, h.timezone
      FROM goals g
      JOIN households h ON h.id = g.household_id
      WHERE g.id = p_goal AND g.household_id = fiscus_household() AND fiscus_context_valid()
        AND g.kind = 'save'
        AND (g.member_id IS NULL OR g.member_id = fiscus_member()
             OR current_setting('app.system', true) = 'on')
    ), events AS (
      -- Every claim the goal has had keeps its history (G17), so this is every account it drew on.
      SELECT e.account_id, e.at, fiscus_budget_month_of((e.at AT TIME ZONE goal.timezone)::date,
          goal.start_day) AS month,
        (e.at AT TIME ZONE goal.timezone)::date AS day,
        CASE WHEN e.reason::text IN ('spent', 'returned') THEN 0
             ELSE coalesce(e.amount_after_minor, 0) - coalesce(e.amount_before_minor, 0)
        END AS fixed_change,
        coalesce(e.percent_after_bps, 0) AS percent_after
      FROM goal_claim_events e
      JOIN goal ON goal.id = e.goal_id
    ), accounts_of AS (
      SELECT DISTINCT account_id FROM events
    ), legs AS (
      -- Money in: linked transfers, and anything filed as a transfer, but not from another of
      -- the goal's own accounts (G4).
      SELECT t.account_id, x.day, fiscus_budget_month_of(x.day, goal.start_day) AS month,
        t.amount_minor
      FROM transactions t
      JOIN goal ON goal.household_id = t.household_id
      CROSS JOIN LATERAL (
        SELECT CASE WHEN goal.date_basis = 'authorized' THEN t.effective_authorized_date
                    ELSE t.effective_date END AS day
      ) x
      LEFT JOIN categories c ON c.id = t.category_id
      LEFT JOIN category_groups cg ON cg.id = c.group_id
      WHERE t.account_id IN (SELECT account_id FROM accounts_of)
        AND t.deleted_at IS NULL AND NOT t.excluded AND NOT t.has_splits
        AND t.currency = goal.base_currency AND t.amount_minor > 0
        AND (t.transfer_group_id IS NOT NULL OR cg.kind = 'transfer')
        AND NOT EXISTS (
          SELECT 1 FROM transactions s
          WHERE t.transfer_group_id IS NOT NULL AND s.transfer_group_id = t.transfer_group_id
            AND s.id <> t.id AND s.deleted_at IS NULL
            AND s.account_id IN (SELECT account_id FROM accounts_of)
        )
    ), months AS (
      SELECT account_id, month, sum(amount_minor) AS new_minor, max(day) AS day
      FROM legs GROUP BY account_id, month
    ), raised AS (
      -- What fixed claims were raised by in the month, less what they were lowered by.
      SELECT account_id, month, greatest(sum(fixed_change), 0) AS raised_minor, max(day) AS day
      FROM events GROUP BY account_id, month
    ), worked AS (
      SELECT coalesce(m.account_id, r.account_id) AS account_id,
        coalesce(m.month, r.month) AS month,
        greatest(m.day, r.day) AS day,
        coalesce(m.new_minor, 0) AS new_minor,
        least(coalesce(r.raised_minor, 0), coalesce(m.new_minor, 0)) AS fixed_minor,
        -- The percentage claimed as the month ended (the last change up to then).
        coalesce((SELECT e.percent_after FROM events e
                  WHERE e.account_id = coalesce(m.account_id, r.account_id)
                    AND e.month <= coalesce(m.month, r.month)
                  ORDER BY e.at DESC LIMIT 1), 0) AS percent_bps
      FROM months m
      FULL JOIN raised r ON r.account_id = m.account_id AND r.month = m.month
    ), contributed AS (
      SELECT account_id, month, day,
        fixed_minor + floor((new_minor - fixed_minor) * percent_bps / 10000.0)::bigint AS amount
      FROM worked
    ), shares AS (
      -- Each owner's part on the day, by their share; the running total keeps it exact.
      SELECT c.month, o.member_id,
        floor(c.amount * sum(o.share_bps) OVER w / 10000.0)::bigint
          - floor(c.amount * (sum(o.share_bps) OVER w - o.share_bps) / 10000.0)::bigint AS amount
      FROM contributed c
      CROSS JOIN LATERAL fiscus_owners_on(c.account_id, c.day) o
      WHERE c.amount > 0
      WINDOW w AS (PARTITION BY c.account_id, c.month ORDER BY o.member_id)
    ), since AS (
      -- A newer member's window, as a budget month (0102, 0109).
      SELECT CASE WHEN f IS NULL THEN NULL ELSE fiscus_budget_month_of(f, goal.start_day) END AS month
      FROM goal CROSS JOIN (SELECT fiscus_history_from() AS f) w
    )
    SELECT s.month, s.member_id, sum(s.amount)::bigint
    FROM shares s
    CROSS JOIN since
    WHERE since.month IS NULL OR s.month >= since.month OR s.member_id = fiscus_member()
    GROUP BY s.month, s.member_id
    HAVING sum(s.amount) > 0
    ORDER BY s.month, s.member_id
  $$;
--> statement-breakpoint

-- Moving out (#253, 0122): keys that keep a row in its household are deferrable, so the move job
-- can carry a purchase and its goal's spend across together.
ALTER TABLE goal_spends
  ALTER CONSTRAINT goal_spends_household_id_transaction_id_transactions_household_id_id_fk
  DEFERRABLE INITIALLY IMMEDIATE;
--> statement-breakpoint
ALTER TABLE goal_spends
  ALTER CONSTRAINT goal_spends_household_id_goal_id_goals_household_id_id_fk
  DEFERRABLE INITIALLY IMMEDIATE;
