// SPDX-License-Identifier: AGPL-3.0-or-later
import { categories, categoryGroups, householdMembers, householdProof } from '@fiscus/db';
import { householdRanges } from '@fiscus/ledger';
import {
  type DepartureStatement,
  type StatementBudgetMonth,
  type StatementGoal,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { BudgetsService } from '../budgets/budgets.service.js';
import { GoalsService } from '../goals/goals.service.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';

/** The fiscal year (its starting calendar year) a month is in. */
const fiscalYearOf = (month: string, startMonth: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m >= startMonth ? y : y - 1;
};

/**
 * The statement a departure takes (#257, D38): the shared budget, shared goals, the settle-up
 * ledger and purchases attributed to the person leaving, worked out as them, through the same
 * services their screens use, so it says what they saw, never more. Built when the move starts.
 */
@Injectable()
export class DepartureStatements {
  constructor(
    private readonly scope: HouseholdScope,
    private readonly budgets: BudgetsService,
    private readonly goals: GoalsService,
  ) {}

  async build(
    ctx: HouseholdContext,
    finalBalances: DepartureStatement['settleUp']['finalBalances'],
  ): Promise<DepartureStatement> {
    const base = await this.scope.run(ctx, async (tx) => {
      const ranges = await householdRanges(tx, ctx.householdId);
      const proof = await householdProof(tx, ctx.householdId);
      const names = new Map(
        (
          await tx
            .select({ id: householdMembers.id, name: householdMembers.displayName })
            .from(householdMembers)
        ).map((m) => [m.id, m.name]),
      );
      const cats = new Map(
        (
          await tx
            .select({ id: categories.id, name: categories.name, group: categoryGroups.name })
            .from(categories)
            .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
        ).map((c) => [c.id, c]),
      );
      // Settle-ups are seen only by the two people they're between (0061): yours, all of them.
      const { rows: settled } = await tx.execute<{
        date: string;
        from_member_id: string;
        to_member_id: string;
        amount_minor: string;
        kind: string;
      }>(
        sql`SELECT date::text, from_member_id, to_member_id, amount_minor::text, kind
            FROM settlements ORDER BY date, created_at`,
      );
      // Purchases for you on accounts you couldn't see: row-level security shows them only because
      // they're attributed to you (F1). The purchase, never the account.
      const { rows: purchases } = await tx.execute<{
        date: string;
        name: string;
        amount_minor: string;
        category_id: string | null;
      }>(
        sql`SELECT t.effective_date::text AS date, t.display_name AS name,
                   t.amount_minor::text, t.category_id
            FROM transactions t
            WHERE t.deleted_at IS NULL AND NOT t.has_splits AND NOT EXISTS (
              SELECT 1 FROM fiscus_account_access() a
              WHERE a.account_id = t.account_id AND a.level IN ('owner', 'full', 'view_only'))
            ORDER BY t.effective_date, t.id`,
      );
      return {
        ranges,
        head: proof.ok ? proof.head : { seq: 0, hash: '' },
        names,
        cats,
        settled,
        purchases,
      };
    });
    const name = (id: string) => base.names.get(id) ?? 'A former member';
    const category = (id: string | null) => (id ? (base.cats.get(id)?.name ?? null) : null);
    const currency = await this.scope.run(ctx, async (tx) => {
      const { rows } = await tx.execute<{ c: string }>(
        sql`SELECT base_currency AS c FROM households WHERE id = ${ctx.householdId}`,
      );
      return rows[0]!.c;
    });
    return {
      currency,
      activityHead: base.head,
      budget: await this.#budget(ctx, base.ranges, category, base.cats),
      goals: await this.#goals(ctx, name),
      settleUp: {
        settlements: base.settled.map((s) => ({
          date: s.date,
          from: name(s.from_member_id),
          to: name(s.to_member_id),
          amountMinor: Number(s.amount_minor),
          kind: s.kind,
        })),
        finalBalances,
      },
      purchases: base.purchases.map((p) => ({
        date: p.date,
        name: p.name,
        amountMinor: Number(p.amount_minor),
        category: category(p.category_id),
      })),
    };
  }

  /** The household's budget, every month from its first to this one, as its screen showed it. */
  async #budget(
    ctx: HouseholdContext,
    ranges: Awaited<ReturnType<typeof householdRanges>>,
    category: (id: string | null) => string | null,
    cats: Map<string, { name: string; group: string }>,
  ): Promise<DepartureStatement['budget']> {
    const shared = (await this.budgets.list(ctx)).find((b) => b.scope === 'household');
    if (!shared) return null;
    const start = ranges.settings.fiscalYearStartMonth;
    const first = shared.startsMonth.slice(0, 7);
    const months: StatementBudgetMonth[] = [];
    for (
      let year = fiscalYearOf(first, start);
      year <= fiscalYearOf(ranges.budgetMonth, start);
      year++
    ) {
      const y = await this.budgets.year(ctx, shared.id, year);
      y.months.forEach((month, i) => {
        if (month < first || month > ranges.budgetMonth) return;
        const lines = y.rows
          .map((r) => ({
            category: category(r.categoryId) ?? 'Uncategorized',
            group: cats.get(r.categoryId)?.group ?? '',
            budgetedMinor: r.months[i]!.budgetedMinor,
            spentMinor: r.months[i]!.spentMinor,
          }))
          .filter((l) => l.spentMinor !== 0 || (l.budgetedMinor ?? 0) !== 0);
        months.push({ month, lines });
      });
    }
    return { name: 'Household budget', months };
  }

  /** The household's goals you could see, with who put in (G7, #133). */
  async #goals(ctx: HouseholdContext, name: (id: string) => string): Promise<StatementGoal[]> {
    const overview = await this.goals.overview(ctx);
    const out: StatementGoal[] = [];
    for (const g of [...overview.goals, ...overview.archived]) {
      if (g.scope !== 'household') continue;
      const c = await this.goals.contributions(ctx, g.id);
      out.push({
        name: g.name,
        kind: g.kind,
        targetMinor: g.targetMinor,
        targetDate: g.targetDate,
        progressMinor: g.progressMinor,
        done: g.done,
        archived: g.archivedAt !== null,
        contributions: c.members.map((m) => ({
          name: name(m.memberId),
          amountMinor: m.totalMinor,
        })),
      });
    }
    return out;
  }
}
