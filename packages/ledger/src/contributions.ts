// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Executor, transactions } from '@fiscus/db';
import type { BudgetScope } from '@fiscus/shared';
import { and, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { transferCounterparts } from './funding.js';
import { ownersOnDates } from './owners.js';
import type { transactionDate } from './ranges.js';

/** Money moved from a member's own account into a joint one (budgeting D2, reports R4). */
export interface ContributionMove {
  /** The date it counts on, per the household's date basis. */
  date: string;
  /** Who moved it; null when the other side isn't one person's. */
  memberId: string | null;
  amountMinor: number;
}

/**
 * Contributions (D2): money moved from a member's own account into a joint one (two or more owners
 * on its date). For the household, what arrived in joint accounts from accounts that aren't joint,
 * including ones you can't see (someone else's own): those name the member, never the account
 * (F1). For a member (`mine`), what left accounts they own alone for a joint one. Settle-ups
 * aren't contributions. From `from`, up to but not including `end` when given.
 */
export async function contributionMoves(
  tx: Executor,
  memberId: string,
  scope: BudgetScope,
  {
    date,
    from,
    end,
    currency,
  }: {
    date: ReturnType<typeof transactionDate>;
    from?: string;
    end?: string;
    currency: string;
  },
): Promise<ContributionMove[]> {
  const legs = await tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      amountMinor: transactions.amountMinor,
      group: transactions.transferGroupId,
      effectiveDate: transactions.effectiveDate,
      date: sql<string>`${date}::text`,
    })
    .from(transactions)
    .where(
      and(
        isNotNull(transactions.transferGroupId),
        isNull(transactions.deletedAt),
        eq(transactions.excluded, false),
        eq(transactions.isSettlement, false),
        eq(transactions.currency, currency),
        from ? gte(date, from) : undefined,
        end ? lt(date, end) : undefined,
        scope === 'household'
          ? sql`${transactions.amountMinor} > 0`
          : sql`${transactions.amountMinor} < 0`,
      ),
    );
  if (legs.length === 0) return [];
  // The other side of each, if you can see it.
  const others = new Map<string, { id: string; accountId: string; effectiveDate: string }[]>();
  for (const { group, ...row } of await tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      group: transactions.transferGroupId,
      effectiveDate: transactions.effectiveDate,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.transferGroupId, [...new Set(legs.map((l) => l.group!))]),
        isNull(transactions.deletedAt),
      ),
    )) {
    others.set(group!, [...(others.get(group!) ?? []), row]);
  }
  const ownersOn = await ownersOnDates(tx, [
    ...new Set([...legs, ...[...others.values()].flat()].map((r) => r.accountId)),
  ]);
  const owners = (r: { accountId: string; effectiveDate: string }) =>
    ownersOn(r.accountId, r.effectiveDate).map((o) => o.memberId);
  const counted = legs
    .map((leg) => ({ leg, other: others.get(leg.group!)?.find((o) => o.id !== leg.id) }))
    .filter(({ leg, other }) => {
      const own = owners(leg);
      return scope === 'household'
        ? own.length >= 2 && (!other || owners(other).length < 2)
        : own.length === 1 && own[0] === memberId && !!other && owners(other).length >= 2;
    });
  if (scope === 'mine') {
    return counted.map(({ leg }) => ({
      date: leg.date,
      memberId,
      amountMinor: -leg.amountMinor,
    }));
  }
  const hidden = await transferCounterparts(
    tx,
    counted.filter((c) => !c.other).map((c) => c.leg.id),
  );
  return counted.map(({ leg, other }) => {
    const from = other ? owners(other) : (hidden.get(leg.id) ?? []);
    return {
      date: leg.date,
      memberId: from.length === 1 ? from[0]! : null,
      amountMinor: leg.amountMinor,
    };
  });
}
