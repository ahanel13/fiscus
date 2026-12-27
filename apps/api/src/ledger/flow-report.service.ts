// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  categories,
  categoryGroups,
  goalSpends,
  householdMembers,
  households,
  tags,
  transactions,
  transactionTags,
} from '@fiscus/db';
import {
  attributedMembers,
  countsInTotals,
  householdRanges,
  isMoneyIn,
  transactionDate,
} from '@fiscus/ledger';
import { averageOf, buckets, type FlowReport, type flowReportQuerySchema } from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, eq, gte, lte, ne, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';
import { resolveParams } from '../ranges/household-ranges.js';
import { spendingLensFilter } from '../visibility/visibility-scope.js';
import { ledgerFilters } from './filters.js';

type Query = z.infer<typeof flowReportQuerySchema>;

/** What each way of breaking it down groups by. `key` is null for Untagged. */
interface Row {
  key: string | null;
  name: string | null;
  group: string | null;
}

/**
 * The Spending and Income reports (#158, reports walkthrough §2): one side of cash flow, counted as
 * it counts (R3), by category, merchant, tag or who it's for, with each period's part.
 */
@Injectable()
export class FlowReportService {
  constructor(private readonly scope: HouseholdScope) {}

  async get(ctx: HouseholdContext, q: Query): Promise<FlowReport> {
    return this.scope.run(ctx, async (tx) => {
      const ranges = await householdRanges(tx, ctx.householdId);
      const [h] = await tx
        .select({ currency: households.baseCurrency })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const currency = h!.currency;
      const date = transactionDate(ranges.dateBasis);
      const out = q.side === 'out';
      const scope: (SQL | undefined)[] = [
        eq(transactions.householdId, ctx.householdId),
        countsInTotals(),
        out ? sql`NOT ${isMoneyIn}` : isMoneyIn,
        await spendingLensFilter(tx, ctx, q.lens),
        ...ledgerFilters(q),
      ];
      const joined = () =>
        tx
          .select({ first: sql<string | null>`min(${date})::text` })
          .from(transactions)
          .leftJoin(categories, eq(categories.id, transactions.categoryId))
          .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId));
      const earliest = (await joined().where(and(...scope)))[0]?.first ?? undefined;
      const resolved = resolveParams(q, ranges, earliest)!;
      const { from, to } = resolved.range;
      const amount = out
        ? sql<string>`(-sum(${transactions.amountMinor}))::text`
        : sql<string>`sum(${transactions.amountMinor})::text`;
      const count = sql<number>`count(*)::int`;
      const within = (a: string, b: string) =>
        and(...scope, eq(transactions.currency, currency), gte(date, a), lte(date, b));

      const daily = (a: string, b: string) =>
        tx
          .select({ day: sql<string>`${date}::text`, amount, count })
          .from(transactions)
          .leftJoin(categories, eq(categories.id, transactions.categoryId))
          .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
          .where(within(a, b))
          .groupBy(date);

      const [uncategorized] = await tx
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(eq(categories.systemKey, 'uncategorized'));
      const nothing = sql<string | null>`NULL::text`;
      const by: { key: SQL<string | null>; name: SQL<string | null>; group: SQL<string | null> } =
        q.by === 'category'
          ? {
              // No category and the Uncategorized one are the same thing: one row.
              key: sql`coalesce(${transactions.categoryId}, ${uncategorized?.id ?? null}::uuid)::text`,
              name: sql`coalesce(${categories.name}, ${uncategorized?.name ?? 'Uncategorized'})`,
              group: sql`CASE WHEN ${categories.systemKey} IS DISTINCT FROM 'uncategorized' THEN ${categoryGroups.name} END`,
            }
          : q.by === 'merchant'
            ? {
                key: sql`${transactions.displayName}`,
                name: sql`${transactions.displayName}`,
                group: nothing,
              }
            : q.by === 'tag'
              ? { key: sql`${tags.id}::text`, name: sql`${tags.name}`, group: nothing }
              : {
                  // As the lens has it (ADR 0006 §5): one person's, or shared.
                  key: sql`CASE WHEN coalesce(array_length(${attributedMembers}, 1), 0) = 1
                    THEN (${attributedMembers})[1]::text ELSE 'shared' END`,
                  name: nothing,
                  group: nothing,
                };
      const rowsIn = async (a: string, b: string): Promise<(Row & DayAmount)[]> => {
        const base = tx
          .select({ ...by, day: sql<string>`${date}::text`, amount, count })
          .from(transactions)
          .leftJoin(categories, eq(categories.id, transactions.categoryId))
          .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId));
        const tagged =
          q.by === 'tag'
            ? base
                .leftJoin(transactionTags, eq(transactionTags.transactionId, transactions.id))
                .leftJoin(tags, eq(tags.id, transactionTags.tagId))
            : base;
        return tagged
          .where(
            and(
              within(a, b),
              // Narrowed to some tags, only those are rows: a purchase's others weren't asked for.
              q.by === 'tag' && q.tags
                ? sql`${tags.id} = ANY(${sql.param(q.tags)}::uuid[])`
                : undefined,
            ),
          )
          .groupBy(sql`1`, sql`2`, sql`3`, date);
      };

      const periods = buckets(resolved.range, resolved.granularity, ranges.settings, ranges.today);
      const days = await daily(from, to);
      const sum = (xs: { amount: string }[]) =>
        Number(xs.reduce((s, x) => s + BigInt(x.amount), 0n));
      const inBucket = periods.map((b) => {
        // Before the first transaction in view there's no data, which isn't the same as zero.
        const known = earliest !== undefined && b.end >= earliest;
        return {
          ...b,
          amountMinor: known ? sum(days.filter((d) => d.day >= b.start && d.day <= b.end)) : null,
        };
      });
      /** The periods an average is over: whole ones with data (ADR 0011 §3). */
      const whole = inBucket.map((b) => !b.partial && b.amountMinor !== null);
      const wholes = whole.filter(Boolean).length;

      const members = await tx
        .select({ id: householdMembers.id, name: householdMembers.displayName })
        .from(householdMembers)
        .where(eq(householdMembers.householdId, ctx.householdId));
      const nameOf = (r: Row) =>
        q.by === 'person'
          ? r.key === 'shared'
            ? null
            : (members.find((m) => m.id === r.key)?.name ?? null)
          : r.name;

      const before = new Map<string | null, number>();
      const names = new Map<string | null, Row>();
      let beforeTotal: number | null = null;
      if (resolved.comparison) {
        const c = resolved.comparison;
        beforeTotal = sum(await daily(c.from, c.to));
        for (const r of await rowsIn(c.from, c.to)) {
          before.set(r.key, (before.get(r.key) ?? 0) + Number(r.amount));
          names.set(r.key, r);
        }
      }
      const rows = new Map<string | null, FlowReport['rows'][number]>();
      const add = (r: Row) => {
        const row = {
          key: r.key,
          name: nameOf(r),
          group: r.group,
          amountMinor: 0,
          beforeMinor: resolved.comparison ? (before.get(r.key) ?? 0) : null,
          averageMinor: null,
          transactions: 0,
          periods: [] as [number, number][],
        };
        rows.set(r.key, row);
        return row;
      };
      for (const r of await rowsIn(from, to)) {
        const row = rows.get(r.key) ?? add(r);
        const minor = Number(r.amount);
        row.amountMinor += minor;
        row.transactions += r.count;
        const at = periods.findIndex((b) => r.day >= b.start && r.day <= b.end);
        const part = row.periods.find(([i]) => i === at);
        if (part) part[1] += minor;
        else row.periods.push([at, minor]);
      }
      // What was there before and isn't now is a change too.
      for (const r of names.values()) if (!rows.has(r.key)) add(r);
      for (const row of rows.values()) {
        row.periods.sort((a, b) => a[0] - b[0]);
        row.averageMinor = wholes
          ? Math.round(row.periods.reduce((s, [i, v]) => s + (whole[i] ? v : 0), 0) / wholes)
          : null;
      }

      const [several] =
        q.by === 'tag' && !q.tags
          ? await tx
              .select({
                n: sql<number>`count(*)::int`,
                amount: sql<string>`coalesce(${out ? sql`-` : sql``}sum(${transactions.amountMinor}), 0)::text`,
              })
              .from(transactions)
              .leftJoin(categories, eq(categories.id, transactions.categoryId))
              .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
              .where(
                and(
                  within(from, to),
                  sql`(SELECT count(*) FROM transaction_tags tt WHERE tt.transaction_id = ${transactions.id}) > 1`,
                ),
              )
          : [];
      const [goals] = out
        ? await tx
            .select({
              amount: sql<string>`coalesce(sum(least(${goalSpends.coveredMinor}, greatest(-${transactions.amountMinor}, 0))), 0)::text`,
            })
            .from(transactions)
            .innerJoin(goalSpends, eq(goalSpends.transactionId, transactions.id))
            .leftJoin(categories, eq(categories.id, transactions.categoryId))
            .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
            .where(within(from, to))
        : [];
      const unconverted = await tx
        .select({ currency: transactions.currency, transactions: count })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .leftJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
        .where(and(...scope, ne(transactions.currency, currency), gte(date, from), lte(date, to)))
        .groupBy(transactions.currency);

      return {
        currency,
        range: resolved.meta,
        buckets: inBucket,
        totals: {
          amountMinor: sum(days),
          beforeMinor: beforeTotal,
          averageMinor: averageOf(
            inBucket.map((b) => ({ value: b.amountMinor, partial: b.partial })),
          ),
          transactions: days.reduce((s, d) => s + d.count, 0),
        },
        rows: [...rows.values()].sort(
          (a, b) => b.amountMinor - a.amountMinor || (a.name ?? '').localeCompare(b.name ?? ''),
        ),
        severalTags:
          several && several.n > 0
            ? { transactions: several.n, amountMinor: Number(several.amount) }
            : null,
        fromGoalsMinor: Number(goals?.amount ?? 0),
        unconverted,
      };
    });
  }
}

interface DayAmount {
  day: string;
  amount: string;
  count: number;
}
