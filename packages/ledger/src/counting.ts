// SPDX-License-Identifier: AGPL-3.0-or-later
import { categories, categoryGroups, transactions } from '@fiscus/db';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';

// What counts as money in and money out, for cash flow, budgets and the weekly recap alike
// (reports walkthrough R3), so their numbers agree. Every expression here needs `categories` and
// `categoryGroups` left-joined to `transactions`.

/** Counted at all: not deleted, excluded, a split's parent (its parts count), or a transfer. */
export const countsInTotals = (): SQL =>
  and(
    isNull(transactions.deletedAt),
    eq(transactions.hasSplits, false),
    eq(transactions.excluded, false),
    sql`${categoryGroups.kind} IS DISTINCT FROM 'transfer'`,
  )!;

/**
 * Money in: what's in an income category, whatever its sign (a clawed-back paycheck lowers it).
 * Everything else is money out, so a refund lowers its category rather than being income. What's
 * uncategorized goes by its sign, until someone says what it is.
 */
export const isMoneyIn: SQL<boolean> = sql<boolean>`(
  coalesce(${categoryGroups.kind} = 'income', false)
  OR ((${transactions.categoryId} IS NULL OR ${categories.systemKey} IS NOT DISTINCT FROM 'uncategorized')
      AND ${transactions.amountMinor} > 0))`;

/** Totals over a group of rows, as text (bigint): income, and spending net of refunds. */
export const moneyInSum: SQL<string> = sql<string>`coalesce(sum(${transactions.amountMinor}) FILTER (WHERE ${isMoneyIn}), 0)::text`;
export const moneyOutSum: SQL<string> = sql<string>`coalesce(-sum(${transactions.amountMinor}) FILTER (WHERE NOT ${isMoneyIn}), 0)::text`;
