// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  accounts,
  balanceSnapshots,
  type Executor,
  households,
  investmentTransactions,
  securities,
} from '@fiscus/db';
import { holdingsValueHistory, type SecurityPricing, type ValuedTrade } from '@fiscus/domain';
import { minorUnitExponent } from '@fiscus/shared';
import { and, asc, eq, inArray, isNotNull, isNull, min, or, sql } from 'drizzle-orm';

// An investment account entered by hand is valued from its holdings (#142, investments walkthrough
// I16), so net worth follows the market: from its first trade on, its balance each day is what it
// held at that day's price, written as balance_snapshots(source = holdings). Those replace the
// balances entered by hand from that day on. Writes only what changed, so running it again is
// cheap. The api runs it after a trade or a price set by hand; the worker daily, after prices.
//
// Which accounts: investment or crypto, with no bank connection and no balance from one (#587), not
// a read-only history copy (#585). A closed one is valued through the day it closed, when it stops counting. One rule for
// the revalue and for what refuses balances entered by hand (`holdingsValuedFrom`).

const TRADE_TYPES = ['buy', 'sell', 'split', 'transfer_in', 'transfer_out'] as const;
/** Income into or out of an imported account's cash (#142): with a quantity, it changes it. */
const CASH_INCOME_TYPES = ['dividend', 'interest', 'fee', 'other'] as const;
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
  const targets = await valuedAccounts(tx, today, accountIds);
  if (targets.length === 0) return { accounts: 0, changed: 0 };
  const { trades, pricing } = await loadHoldings(
    tx,
    targets.map((a) => a.id),
    today,
  );

  let valued = 0;
  let changed = 0;
  for (const account of targets) {
    const own = trades.get(account.id) ?? [];
    const points = holdingsValueHistory(own, pricing, account.currency, account.through);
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

/** Each account's trades (oldest first, as `ValuedTrade`s) and how its securities are priced. */
export interface LoadedHoldings {
  trades: Map<string, ValuedTrade[]>;
  pricing: Map<string, SecurityPricing>;
}

/**
 * Loads what values accounts from their holdings: their trades, and their securities' prices
 * through `today`, from the last close before the first trade. Shared by the revalue and by
 * performance (#144), so both price a day alike.
 */
export async function loadHoldings(
  tx: Executor,
  ids: readonly string[],
  today: string,
): Promise<LoadedHoldings> {
  if (ids.length === 0) return { trades: new Map(), pricing: new Map() };
  const tradeRows = await tx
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
        inArray(investmentTransactions.accountId, [...ids]),
        isNotNull(investmentTransactions.securityId),
        or(
          inArray(investmentTransactions.type, [...TRADE_TYPES]),
          and(
            inArray(investmentTransactions.type, [...CASH_INCOME_TYPES]),
            isNotNull(investmentTransactions.quantity),
          ),
        ),
      ),
    )
    .orderBy(asc(investmentTransactions.date), asc(investmentTransactions.createdAt));
  const securityIds = [...new Set(tradeRows.map((t) => t.securityId!))];
  const secs = securityIds.length
    ? await tx.select().from(securities).where(inArray(securities.id, securityIds))
    : [];
  const symbols = [...new Set(secs.flatMap((s) => (s.ticker ? [s.ticker.toUpperCase()] : [])))];
  const closes = new Map<string, { asOf: string; close: number; currency: string | null }[]>();
  if (symbols.length) {
    const first = tradeRows[0]!.date;
    // From the last close before the first trade on, in each currency it's quoted in, so its
    // first day has a price too.
    const { rows } = await tx.execute<{
      symbol: string;
      as_of: string;
      close: string;
      currency: string | null;
    }>(sql`
      SELECT symbol, as_of::text, close::text, currency FROM prices
      WHERE symbol = ANY (${sql`ARRAY[${sql.join(
        symbols.map((s) => sql`${s}`),
        sql`, `,
      )}]::text[]`})
        AND as_of >= coalesce(
          (SELECT max(p.as_of) FROM prices p
           WHERE p.symbol = prices.symbol AND p.as_of <= ${first}::date
             AND p.currency IS NOT DISTINCT FROM prices.currency),
          ${first}::date)
        AND as_of <= ${today}::date
      ORDER BY symbol, as_of`);
    for (const r of rows) {
      const list = closes.get(r.symbol) ?? [];
      list.push({ asOf: r.as_of, close: Number(r.close), currency: r.currency });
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
        // A close quoted in another currency than the security's isn't its price (#586). One
        // with no currency recorded is taken as the security's, as the Investments page does.
        // A coin isn't priced by a ticker's close: "BTC" is a listed fund's too (#146).
        closes: (
          (s.ticker && s.type !== 'crypto' && closes.get(s.ticker.toUpperCase())) ||
          []
        ).filter((c) => c.currency === null || c.currency.toUpperCase() === s.currency),
      },
    ]),
  );

  const trades = new Map<string, ValuedTrade[]>();
  for (const t of tradeRows) {
    const list = trades.get(t.accountId) ?? [];
    list.push({
      securityId: t.securityId!,
      date: t.date,
      type: t.type,
      quantity: t.quantity === null ? null : Number(t.quantity),
      price: t.price === null ? null : Number(t.price),
    });
    trades.set(t.accountId, list);
  }
  return { trades, pricing };
}

interface ValuedAccount {
  id: string;
  householdId: string;
  currency: string;
  /** The last day it's valued: `today`, or the day it closed if that's earlier. */
  through: string;
}

/** The accounts valued from their holdings (only `accountIds`, when given): see the top. */
async function valuedAccounts(
  tx: Executor,
  today: string,
  accountIds?: readonly string[],
): Promise<ValuedAccount[]> {
  const closedOn = sql<
    string | null
  >`((${accounts.closedAt} AT TIME ZONE ${households.timezone})::date)::text`;
  const rows = await tx
    .select({
      id: accounts.id,
      householdId: accounts.householdId,
      currency: accounts.currency,
      closedOn,
    })
    .from(accounts)
    .innerJoin(households, eq(households.id, accounts.householdId))
    .where(
      and(
        inArray(accounts.type, [...VALUED_TYPES]),
        isNull(accounts.connectionId),
        isNull(accounts.historyCopyId),
        // One that has synced from a bank keeps the bank's balances, also once disconnected:
        // its trades entered by hand don't replace them (#587).
        sql`NOT EXISTS (SELECT 1 FROM balance_snapshots p
              WHERE p.account_id = ${accounts.id} AND p.source = 'provider')`,
        accountIds ? inArray(accounts.id, [...accountIds]) : undefined,
      ),
    );
  return rows.map(({ closedOn: closed, ...a }) => ({
    ...a,
    through: closed !== null && closed < today ? closed : today,
  }));
}

/**
 * The first day each account's balance comes from its holdings: the day of its first trade, if
 * it's valued from them (see the top) and that day has come. Accounts not valued aren't in it.
 * Balances entered by hand are refused from that day on, and kept before it.
 */
export async function holdingsValuedFromMany(
  tx: Executor,
  today: string,
  accountIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (accountIds.length === 0) return out;
  const targets = await valuedAccounts(tx, today, accountIds);
  if (targets.length === 0) return out;
  const firsts = await tx
    .select({
      accountId: investmentTransactions.accountId,
      first: min(investmentTransactions.date),
    })
    .from(investmentTransactions)
    .where(
      and(
        inArray(
          investmentTransactions.accountId,
          targets.map((t) => t.id),
        ),
        isNotNull(investmentTransactions.securityId),
        inArray(investmentTransactions.type, [...TRADE_TYPES]),
      ),
    )
    .groupBy(investmentTransactions.accountId);
  const through = new Map(targets.map((t) => [t.id, t.through]));
  for (const f of firsts) {
    if (f.first !== null && f.first <= through.get(f.accountId)!) out.set(f.accountId, f.first);
  }
  return out;
}

/** The first day an account's balance comes from its holdings, or null if it doesn't. */
export async function holdingsValuedFrom(
  tx: Executor,
  today: string,
  accountId: string,
): Promise<string | null> {
  return (await holdingsValuedFromMany(tx, today, [accountId])).get(accountId) ?? null;
}

/**
 * Turns an account's balances valued from its holdings into entered ones, for an account that
 * stops being valued from them: linked to a bank (#587). It keeps its history, as linking does
 * (D5), and those days become anchors like any entered balance.
 */
export async function releaseHoldingsValue(tx: Executor, accountId: string): Promise<number> {
  const rows = await tx
    .update(balanceSnapshots)
    .set({ source: 'manual', updatedAt: new Date() })
    .where(and(eq(balanceSnapshots.accountId, accountId), eq(balanceSnapshots.source, 'holdings')))
    .returning({ asOf: balanceSnapshots.asOf });
  return rows.length;
}
