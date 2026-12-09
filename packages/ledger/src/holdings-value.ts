// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  accounts,
  balanceSnapshots,
  type Executor,
  investmentTransactions,
  securities,
} from '@fiscus/db';
import { holdingsValueHistory, type SecurityPricing, type ValuedTrade } from '@fiscus/domain';
import { minorUnitExponent } from '@fiscus/shared';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

// An investment account entered by hand is valued from its holdings (#142, investments walkthrough
// I16), so net worth follows the market: from its first trade on, its balance each day is what it
// held at that day's price, written as balance_snapshots(source = holdings). Those replace the
// balances entered by hand from that day on. Writes only what changed, so running it again is
// cheap. The api runs it after a trade or a price set by hand; the worker daily, after prices.

const TRADE_TYPES = ['buy', 'sell', 'split', 'transfer_in', 'transfer_out'] as const;
const VALUED_TYPES = ['investment', 'crypto'] as const;

export interface RevalueResult {
  /** Accounts valued from their holdings. */
  accounts: number;
  /** Balance days written or removed. */
  changed: number;
}

/**
 * Revalues the household's investment accounts entered by hand (only `accountIds`, when given)
 * through `today`, the household's today. Runs in the caller's context: an account it can't
 * write is the caller's to leave out.
 */
export async function revalueHoldingAccounts(
  tx: Executor,
  today: string,
  accountIds?: readonly string[],
): Promise<RevalueResult> {
  if (accountIds?.length === 0) return { accounts: 0, changed: 0 };
  const targets = await tx
    .select({ id: accounts.id, householdId: accounts.householdId, currency: accounts.currency })
    .from(accounts)
    .where(
      and(
        inArray(accounts.type, [...VALUED_TYPES]),
        isNull(accounts.connectionId),
        isNull(accounts.historyCopyId),
        isNull(accounts.closedAt),
        accountIds ? inArray(accounts.id, [...accountIds]) : undefined,
      ),
    );
  if (targets.length === 0) return { accounts: 0, changed: 0 };
  const ids = targets.map((a) => a.id);
  const trades = await tx
    .select({
      accountId: investmentTransactions.accountId,
      securityId: investmentTransactions.securityId,
      date: investmentTransactions.date,
      type: investmentTransactions.type,
      quantity: investmentTransactions.quantity,
      price: investmentTransactions.price,
    })
    .from(investmentTransactions)
    .where(
      and(
        inArray(investmentTransactions.accountId, ids),
        isNotNull(investmentTransactions.securityId),
        inArray(investmentTransactions.type, [...TRADE_TYPES]),
      ),
    )
    .orderBy(asc(investmentTransactions.date), asc(investmentTransactions.createdAt));
  const securityIds = [...new Set(trades.map((t) => t.securityId!))];
  const secs = securityIds.length
    ? await tx.select().from(securities).where(inArray(securities.id, securityIds))
    : [];
  const symbols = [...new Set(secs.flatMap((s) => (s.ticker ? [s.ticker.toUpperCase()] : [])))];
  const closes = new Map<string, { asOf: string; close: number }[]>();
  if (symbols.length) {
    const first = trades[0]!.date;
    // From the last close before the first trade on, so its first day has a price too.
    const { rows } = await tx.execute<{ symbol: string; as_of: string; close: string }>(sql`
      SELECT symbol, as_of::text, close::text FROM prices
      WHERE symbol = ANY (${sql`ARRAY[${sql.join(
        symbols.map((s) => sql`${s}`),
        sql`, `,
      )}]::text[]`})
        AND as_of >= coalesce(
          (SELECT max(p.as_of) FROM prices p WHERE p.symbol = prices.symbol AND p.as_of <= ${first}::date),
          ${first}::date)
        AND as_of <= ${today}::date
      ORDER BY symbol, as_of`);
    for (const r of rows) {
      const list = closes.get(r.symbol) ?? [];
      list.push({ asOf: r.as_of, close: Number(r.close) });
      closes.set(r.symbol, list);
    }
  }
  const pricing = new Map<string, SecurityPricing>(
    secs.map((s) => [
      s.id,
      {
        currency: s.currency,
        minorPerUnit: 10 ** minorUnitExponent(s.currency),
        manualPrice: s.manualPrice === null ? null : Number(s.manualPrice),
        manualPriceAsOf: s.manualPriceAsOf,
        cash: s.type === 'cash',
        closes: (s.ticker && closes.get(s.ticker.toUpperCase())) || [],
      },
    ]),
  );

  let valued = 0;
  let changed = 0;
  for (const account of targets) {
    const own: ValuedTrade[] = trades
      .filter((t) => t.accountId === account.id)
      .map((t) => ({
        securityId: t.securityId!,
        date: t.date,
        type: t.type,
        quantity: t.quantity === null ? null : Number(t.quantity),
        price: t.price === null ? null : Number(t.price),
      }));
    const points = holdingsValueHistory(own, pricing, account.currency, today);
    const first = points[0]?.asOf;
    if (first !== undefined) valued++;
    const existing = await tx
      .select({
        asOf: balanceSnapshots.asOf,
        balanceMinor: balanceSnapshots.balanceMinor,
        source: balanceSnapshots.source,
      })
      .from(balanceSnapshots)
      .where(
        and(
          eq(balanceSnapshots.accountId, account.id),
          first === undefined
            ? eq(balanceSnapshots.source, 'holdings')
            : or(
                eq(balanceSnapshots.source, 'holdings'),
                sql`${balanceSnapshots.asOf} >= ${first}::date`,
              ),
        ),
      );
    const want = new Map(points.map((p) => [p.asOf, p.valueMinor]));
    const gone = existing.filter((e) => !want.has(e.asOf)).map((e) => e.asOf);
    const have = new Map(existing.map((e) => [e.asOf, e]));
    const write = points.filter((p) => {
      const e = have.get(p.asOf);
      return !e || e.source !== 'holdings' || e.balanceMinor !== p.valueMinor;
    });
    if (gone.length) {
      await tx
        .delete(balanceSnapshots)
        .where(
          and(eq(balanceSnapshots.accountId, account.id), inArray(balanceSnapshots.asOf, gone)),
        );
    }
    if (write.length) {
      await tx
        .insert(balanceSnapshots)
        .values(
          write.map((p) => ({
            accountId: account.id,
            householdId: account.householdId,
            asOf: p.asOf,
            balanceMinor: p.valueMinor,
            availableMinor: null,
            creditLimitMinor: null,
            source: 'holdings' as const,
          })),
        )
        .onConflictDoUpdate({
          target: [balanceSnapshots.accountId, balanceSnapshots.asOf],
          set: {
            balanceMinor: sql`excluded.balance_minor`,
            availableMinor: null,
            creditLimitMinor: null,
            source: 'holdings',
            importBatchId: null,
            updatedAt: new Date(),
          },
        });
    }
    changed += gone.length + write.length;
  }
  return { accounts: valued, changed };
}

/** Whether an account's balance comes from its holdings: entered by hand, with trades. */
export async function valuedByHoldings(tx: Executor, accountId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ yes: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM accounts a JOIN investment_transactions t ON t.account_id = a.id
      WHERE a.id = ${accountId} AND a.connection_id IS NULL AND a.type IN ('investment', 'crypto')
        AND t.security_id IS NOT NULL
        AND t.type IN ('buy', 'sell', 'split', 'transfer_in', 'transfer_out')
    ) AS yes`);
  return rows[0]?.yes ?? false;
}
