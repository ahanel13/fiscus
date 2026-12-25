// SPDX-License-Identifier: AGPL-3.0-or-later
import { categories, categoryGroups, type Executor, households, transactions } from '@fiscus/db';
import {
  type ContributionMove,
  contributionMoves,
  countsInTotals,
  householdRanges,
  moneyInSum,
  moneyOutSum,
  transactionDate,
} from '@fiscus/ledger';
import {
  averageOf,
  buckets,
  type CashFlow,
  type CashFlowBreakdown,
  type CashFlowBucket,
  type cashFlowQuerySchema,
  type CashFlowTotals,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, lte, ne, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';
import { resolveParams } from '../ranges/household-ranges.js';
import { spendingLensFilter } from '../visibility/visibility-scope.js';

type Query = z.infer<typeof cashFlowQuerySchema>;

/** Contributions under a lens, signed: in for Ours, out for one member, none for everything. */
async function contributionsFor(
  tx: Executor,
  ctx: HouseholdContext,
  lens: Query['lens'],
  date: ReturnType<typeof transactionDate>,
  currency: string,
): Promise<ContributionMove[]> {
  if (lens === 'all') return [];
  if (lens === 'shared') {
    return contributionMoves(tx, ctx.memberId, 'household', { date, currency });
  }
  const member = lens === 'me' ? ctx.memberId : lens.slice('member:'.length);
  const out = await contributionMoves(tx, member, 'mine', { date, currency });
  return out.map((m) => ({ ...m, amountMinor: -m.amountMinor }));
}

function byMember(moves: ContributionMove[]): CashFlow['contributors'] {
  const sums = new Map<string | null, number>();
  for (const m of moves) sums.set(m.memberId, (sums.get(m.memberId) ?? 0) + m.amountMinor);
  return [...sums]
    .map(([memberId, amountMinor]) => ({ memberId, amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor);
}

/**
 * Income, spending, and net per period, "visible to you" (F3), under the spending lens (ADR 0006
 * §5) and the household's time settings (ADR 0011). Leaves out transfers (they move money, they
 * don't earn or spend it), excluded transactions, and split parents (their parts count instead).
 * A refund lowers spending, as in budgets (reports walkthrough R3). Contributions to joint
 * accounts are a line of their own under Ours and one member's lens (R4).
 */
@Injectable()
export class CashFlowService {
  constructor(private readonly scope: HouseholdScope) {}

  async get(ctx: HouseholdContext, q: Query): Promise<CashFlow> {
    return this.scope.run(ctx, async (tx) => {
      const ranges = await householdRanges(tx, ctx.householdId);
      const [h] = await tx
        .select({ currency: households.baseCurrency })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const date = transactionDate(ranges.dateBasis);
      const lens = await spendingLensFilter(tx, ctx, q.lens);
      const scope: (SQL | undefined)[] = [
        eq(transactions.householdId, ctx.householdId),
        countsInTotals(),
        lens,
      ];
      const moves = await contributionsFor(tx, ctx, q.lens, date, h!.currency);

      const [first] = await tx
        .select({ d: sql<string | null>`min(${date})::text` })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
        .where(and(...scope));
      const earliest = [first?.d, ...moves.map((m) => m.date)]
        .filter((d) => d != null)
        .reduce<string | undefined>((a, d) => (a === undefined || d < a ? d : a), undefined);
      const resolved = resolveParams(q, ranges, earliest)!;

      /** Income and spending per day in a range, in the household currency. */
      const daily = async (from: string, to: string) => {
        const rows = await tx
          .select({
            day: sql<string>`${date}::text`,
            income: moneyInSum,
            spending: moneyOutSum,
          })
          .from(transactions)
          .leftJoin(categories, eq(categories.id, transactions.categoryId))
          .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
          .where(
            and(...scope, eq(transactions.currency, h!.currency), gte(date, from), lte(date, to)),
          )
          .groupBy(date);
        return rows.map((r) => ({
          day: r.day,
          income: BigInt(r.income),
          spending: BigInt(r.spending),
        }));
      };
      const inRange = (from: string, to: string) =>
        moves.filter((m) => m.date >= from && m.date <= to);
      const totals = (
        days: { day: string; income: bigint; spending: bigint }[],
        from: string,
        to: string,
      ): CashFlowTotals => {
        const within = days.filter((d) => d.day >= from && d.day <= to);
        const income = within.reduce((s, d) => s + d.income, 0n);
        const spending = within.reduce((s, d) => s + d.spending, 0n);
        const contributed = inRange(from, to).reduce((s, m) => s + BigInt(m.amountMinor), 0n);
        return {
          incomeMinor: Number(income),
          spendingMinor: Number(spending),
          contributionsMinor: Number(contributed),
          netMinor: Number(income - spending + contributed),
        };
      };

      const days = await daily(resolved.range.from, resolved.range.to);
      const out: CashFlowBucket[] = buckets(
        resolved.range,
        resolved.granularity,
        ranges.settings,
        ranges.today,
      ).map((b) => {
        // Before the first transaction in view there's no data, which isn't the same as zero.
        if (!earliest || b.end < earliest) {
          return {
            ...b,
            incomeMinor: null,
            spendingMinor: null,
            contributionsMinor: null,
            netMinor: null,
          };
        }
        return { ...b, ...totals(days, b.start, b.end) };
      });

      const [other] = await tx
        .select({ n: sql<number>`count(*)::int`, currency: transactions.currency })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
        .where(
          and(
            ...scope,
            ne(transactions.currency, h!.currency),
            gte(date, resolved.range.from),
            lte(date, resolved.range.to),
          ),
        )
        .groupBy(transactions.currency);
      const average = (pick: (b: CashFlowBucket) => number | null) =>
        averageOf(out.map((b) => ({ value: pick(b), partial: b.partial })));

      return {
        currency: h!.currency,
        range: resolved.meta,
        buckets: out,
        totals: totals(days, resolved.range.from, resolved.range.to),
        contributors:
          q.lens === 'shared' ? byMember(inRange(resolved.range.from, resolved.range.to)) : [],
        averages: {
          incomeMinor: average((b) => b.incomeMinor),
          spendingMinor: average((b) => b.spendingMinor),
          contributionsMinor: average((b) => b.contributionsMinor),
          netMinor: average((b) => b.netMinor),
        },
        comparison: resolved.comparison
          ? totals(
              await daily(resolved.comparison.from, resolved.comparison.to),
              resolved.comparison.from,
              resolved.comparison.to,
            )
          : null,
        unconverted: other ? [{ currency: other.currency, transactions: other.n }] : [],
      };
    });
  }

  /**
   * Income and spending in a range by category, or by merchant name (#208, the MCP's
   * GetSpendingByCategory), counting as cash flow does: visible to you, under the lens, without
   * transfers, excluded transactions or split parents, in the household's currency.
   */
  async breakdown(
    ctx: HouseholdContext,
    q: Query & { by: 'category' | 'merchant'; categoryIds?: string[] },
  ): Promise<CashFlowBreakdown> {
    return this.scope.run(ctx, async (tx) => {
      const ranges = await householdRanges(tx, ctx.householdId);
      const [h] = await tx
        .select({ currency: households.baseCurrency })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const date = transactionDate(ranges.dateBasis);
      const [first] =
        q.range === 'all_time'
          ? await tx.select({ d: sql<string | null>`min(${date})::text` }).from(transactions)
          : [];
      const resolved = resolveParams(q, ranges, first?.d ?? undefined)!;
      const where = and(
        eq(transactions.householdId, ctx.householdId),
        countsInTotals(),
        await spendingLensFilter(tx, ctx, q.lens),
        eq(transactions.currency, h!.currency),
        gte(date, resolved.range.from),
        lte(date, resolved.range.to),
        q.categoryIds?.length ? inArray(transactions.categoryId, q.categoryIds) : undefined,
      );
      const [uncategorized] = await tx
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(eq(categories.systemKey, 'uncategorized'));
      const income = moneyInSum;
      const spending = moneyOutSum;
      const count = sql<number>`count(*)::int`;
      const rows =
        q.by === 'category'
          ? await tx
              .select({
                // No category and the Uncategorized one are the same thing: one row.
                categoryId: sql<
                  string | null
                >`coalesce(${transactions.categoryId}, ${uncategorized?.id ?? null}::uuid)`,
                name: sql<string>`coalesce(${categories.name}, ${uncategorized?.name ?? 'Uncategorized'})`,
                group: sql<
                  string | null
                >`CASE WHEN ${categories.systemKey} IS DISTINCT FROM 'uncategorized' THEN ${categoryGroups.name} END`,
                income,
                spending,
                count,
              })
              .from(transactions)
              .leftJoin(categories, eq(categories.id, transactions.categoryId))
              .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
              .where(where)
              .groupBy(sql`1`, sql`2`, sql`3`)
          : await tx
              .select({
                categoryId: sql<string | null>`NULL`,
                name: transactions.displayName,
                group: sql<string | null>`NULL`,
                income,
                spending,
                count,
              })
              .from(transactions)
              .leftJoin(categories, eq(categories.id, transactions.categoryId))
              .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
              .where(where)
              .groupBy(transactions.displayName);
      return {
        currency: h!.currency,
        from: resolved.range.from,
        to: resolved.range.to,
        rows: rows
          .map((r) => ({
            categoryId: r.categoryId,
            name: r.name,
            group: r.group,
            incomeMinor: Number(r.income),
            spendingMinor: Number(r.spending),
            transactions: r.count,
          }))
          .sort((a, b) => b.spendingMinor - a.spendingMinor || b.incomeMinor - a.incomeMinor),
      };
    });
  }
}
