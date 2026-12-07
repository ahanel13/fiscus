// SPDX-License-Identifier: AGPL-3.0-or-later
import { accounts, type Executor, goalSpendDraws, goalSpends, goals } from '@fiscus/db';
import type { GoalSpend, GoalSpendPreview } from '@fiscus/shared';
import { eq, inArray, sql } from 'drizzle-orm';

// Spending from a goal (#139; goals and budgets G6, G14, goals walkthrough §7, G20). The database
// does the work (fiscus_spend_from_goal(), migration 0124): it lowers the goal's claims in order and
// keeps what it took, so unlinking gives it back. These run in the caller's context.

/** Why a purchase couldn't be paid from a goal, as the database says it. */
export type GoalSpendRefusal =
  | 'forbidden'
  | 'not_found'
  | 'not_a_purchase'
  | 'not_savings'
  | 'goal_archived'
  | 'not_yours_alone';

const REFUSALS: Record<string, GoalSpendRefusal> = {
  goal_spends_purchase: 'not_a_purchase',
  goal_spends_savings: 'not_savings',
  goal_spends_archived: 'goal_archived',
  goal_spends_own: 'not_yours_alone',
};

/** The refusal an error from fiscus_spend_from_goal() or fiscus_goal_spend_undo() stands for. */
export function goalSpendRefusal(err: unknown): GoalSpendRefusal | undefined {
  type Err = { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };
  for (let e = err as Err | undefined; e;) {
    if (typeof e.constraint === 'string' && REFUSALS[e.constraint]) return REFUSALS[e.constraint];
    // Its own refusals, not a privilege the database lacks.
    const ours = typeof e.message === 'string' && e.message.startsWith('Not yours');
    if (e.code === '42501' && ours) return 'forbidden';
    if (e.code === 'P0002' && typeof e.message === 'string' && e.message.startsWith('No such')) {
      return 'not_found';
    }
    e = e.cause as typeof e;
  }
  return undefined;
}

/**
 * Pays a purchase from a savings goal, in place of any goal it was paid from before, and returns
 * what the goal covered. `accountIds` go first, in order (G20). Throws as the database refuses:
 * see goalSpendRefusal().
 */
export async function spendFromGoal(
  tx: Executor,
  transactionId: string,
  goalId: string,
  accountIds: string[] = [],
  ruleId: string | null = null,
): Promise<number> {
  const { rows } = await tx.execute<{ covered: string }>(
    sql`SELECT fiscus_spend_from_goal(${transactionId}::uuid, ${goalId}::uuid,
          ${`{${accountIds.join(',')}}`}::uuid[], ${ruleId}::uuid) AS covered`,
  );
  return Number(rows[0]!.covered);
}

/** No longer paid from a goal: its claims get back what it took. False when it wasn't. */
export async function undoGoalSpend(tx: Executor, transactionId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ undone: boolean }>(
    sql`SELECT fiscus_goal_spend_undo(${transactionId}::uuid) AS undone`,
  );
  return rows[0]!.undone;
}

/**
 * What paying a purchase from a goal would do, worked out by doing it and taking it back: the
 * same order, the same amounts, nothing kept.
 */
export async function previewGoalSpend(
  tx: Executor,
  transactionId: string,
  goalId: string,
  accountIds: string[] = [],
): Promise<GoalSpendPreview> {
  class Rollback extends Error {
    constructor(readonly preview: GoalSpendPreview) {
      super('preview');
    }
  }
  try {
    await tx.transaction(async (sp) => {
      const before = await claimWorth(sp, goalId);
      const covered = await spendFromGoal(sp, transactionId, goalId, accountIds);
      const draws = await sp
        .select({ accountId: goalSpendDraws.accountId, amountMinor: goalSpendDraws.amountMinor })
        .from(goalSpendDraws)
        .where(eq(goalSpendDraws.transactionId, transactionId));
      const [t] = (
        await sp.execute<{ amount_minor: string }>(
          sql`SELECT amount_minor FROM transactions WHERE id = ${transactionId}::uuid`,
        )
      ).rows;
      const names = await accountNames(
        sp,
        draws.map((d) => d.accountId),
      );
      throw new Rollback({
        goalId,
        coveredMinor: covered,
        uncoveredMinor: Math.max(0, -Number(t!.amount_minor) - covered),
        draws: draws.map((d) => {
          const was = before.get(d.accountId) ?? d.amountMinor;
          return {
            accountId: d.accountId,
            accountName: names.get(d.accountId) ?? null,
            beforeMinor: was,
            afterMinor: Math.max(0, was - d.amountMinor),
          };
        }),
      });
    });
  } catch (err) {
    if (err instanceof Rollback) return err.preview;
    throw err;
  }
  throw new Error('unreachable');
}

/** Each of a goal's claims' worth now, by account (fiscus_goal_claim_values(), 0088). */
async function claimWorth(tx: Executor, goalId: string): Promise<Map<string, number>> {
  const { rows } = await tx.execute<{ account_id: string; value_minor: string }>(
    sql`SELECT account_id, value_minor FROM fiscus_goal_claim_values() WHERE goal_id = ${goalId}::uuid`,
  );
  return new Map(rows.map((r) => [r.account_id, Number(r.value_minor)]));
}

/** Names of the accounts the caller sees (row-level security); others are left out (G7). */
async function accountNames(tx: Executor, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(inArray(accounts.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** The goals these transactions were paid from, of the goals the caller sees (G15). */
export async function goalSpendsOf(
  tx: Executor,
  transactionIds: string[],
): Promise<Map<string, GoalSpend>> {
  const out = new Map<string, GoalSpend>();
  if (transactionIds.length === 0) return out;
  const spends = await tx
    .select({
      transactionId: goalSpends.transactionId,
      goalId: goalSpends.goalId,
      goalName: goals.name,
      coveredMinor: goalSpends.coveredMinor,
      ruleId: goalSpends.ruleId,
    })
    .from(goalSpends)
    .innerJoin(goals, eq(goals.id, goalSpends.goalId))
    .where(inArray(goalSpends.transactionId, transactionIds));
  if (spends.length === 0) return out;
  const draws = await tx
    .select()
    .from(goalSpendDraws)
    .where(
      inArray(
        goalSpendDraws.transactionId,
        spends.map((s) => s.transactionId),
      ),
    );
  const names = await accountNames(tx, [...new Set(draws.map((d) => d.accountId))]);
  for (const s of spends) {
    out.set(s.transactionId, {
      goalId: s.goalId,
      goalName: s.goalName,
      coveredMinor: s.coveredMinor,
      draws: draws
        .filter((d) => d.transactionId === s.transactionId)
        .sort((a, b) => b.amountMinor - a.amountMinor)
        .map((d) => ({
          accountId: d.accountId,
          accountName: names.get(d.accountId) ?? null,
          amountMinor: d.amountMinor,
        })),
      byRule: s.ruleId !== null,
    });
  }
  return out;
}
