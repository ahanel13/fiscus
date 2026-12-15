// SPDX-License-Identifier: AGPL-3.0-or-later
import { accounts, type Executor, investmentTransactions, securities } from '@fiscus/db';
import { minorUnitExponent } from '@fiscus/shared';
import {
  holdingsMarketChanges,
  type LotTransaction,
  type PerformanceFlow,
  type PerformanceValue,
  replayLots,
} from '@fiscus/domain';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { holdingsValuedFromMany, loadHoldings } from './holdings-value.js';

// What investment performance is worked out from (#144, investments walkthrough §1, I3): the
// value each day of the accounts valued from their holdings (#142), and what moved in or out,
// each account weighted by its share under the lens, as net worth weights it.
//
// Only those accounts: what was put in is only known from holdings. An account with only a
// balance (a bank that sends just that, or one typed in) can't say how much of a change was a
// deposit, so it's left out rather than guessed at. Each counts from its first trade: balances
// typed in before it are left out too, so a holding first entered is put in, not gained.
//
// The market is what its holdings' prices did (`holdingsMarketChanges`); the rest of a change
// in value moved in or out: a buy at what it cost, a sell at what it brought, transfers, cash,
// and a security priced for the first time.

export interface PerformanceAccount {
  id: string;
  /** Its share under the lens, in basis points (10000 is all of it). */
  weightBps: number;
}

export interface PerformanceInputs {
  values: PerformanceValue[];
  flows: PerformanceFlow[];
  /** Dividends and interest entered during the range. */
  incomeMinor: number;
  /** The accounts counted: those valued from their holdings. */
  counted: string[];
  /** The first day any of them held something: their first trade. */
  firstHeld: string | null;
  /** Each sell through `to`, weighted: its realized gain, null when its cost isn't known. */
  realized: { date: string; gainMinor: number | null }[];
}

const weigh = (minor: number, bps: number) => Math.round((minor * bps) / 10000);

const prevDay = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** The accounts' values through `to`, and what moved in or out and was earned from `from` on. */
export async function performanceInputs(
  tx: Executor,
  list: readonly PerformanceAccount[],
  from: string,
  to: string,
  today: string,
): Promise<PerformanceInputs> {
  const empty = {
    values: [],
    flows: [],
    incomeMinor: 0,
    counted: [],
    firstHeld: null,
    realized: [],
  };
  if (list.length === 0) return empty;
  // Only accounts valued from their holdings, each from its first trade.
  const valuedFrom = await holdingsValuedFromMany(
    tx,
    today,
    list.map((a) => a.id),
  );
  if (valuedFrom.size === 0) return empty;
  const ids = [...valuedFrom.keys()];
  const weight = new Map(list.map((a) => [a.id, a.weightBps]));
  const idArray = sql`${sql.param(ids)}::uuid[]`;

  const { rows: snaps } = await tx.execute<{
    account_id: string;
    as_of: string;
    balance_minor: string;
  }>(sql`
    SELECT account_id, as_of::text, balance_minor::text FROM balance_snapshots
    WHERE account_id = ANY (${idArray}) AND as_of <= ${to}::date
    ORDER BY account_id, as_of`);
  const balances = new Map<string, { asOf: string; valueMinor: number }[]>();
  for (const r of snaps) {
    if (r.as_of < valuedFrom.get(r.account_id)!) continue;
    const own = balances.get(r.account_id) ?? [];
    own.push({ asOf: r.as_of, valueMinor: Number(r.balance_minor) });
    balances.set(r.account_id, own);
  }

  const { trades, pricing } = await loadHoldings(tx, ids, today);
  const currencies = new Map(
    (
      await tx
        .select({ id: accounts.id, currency: accounts.currency })
        .from(accounts)
        .where(inArray(accounts.id, ids))
    ).map((a) => [a.id, a.currency]),
  );
  const through = to < today ? to : today;

  const flows: PerformanceFlow[] = [];
  for (const id of ids) {
    const bps = weight.get(id)!;
    const moves = new Map(
      holdingsMarketChanges(trades.get(id) ?? [], pricing, currencies.get(id)!, through).map(
        (c) => [c.asOf, c.marketMinor],
      ),
    );
    // Each day's change from the day before, from nothing before its first trade.
    const changes = new Map<string, number>();
    let before = 0;
    for (const p of balances.get(id) ?? []) {
      if (p.asOf >= from) changes.set(p.asOf, p.valueMinor - before);
      before = p.valueMinor;
    }
    for (const day of new Set([...changes.keys(), ...moves.keys()])) {
      if (day < from || day > to) continue;
      const amount = (changes.get(day) ?? 0) - (moves.get(day) ?? 0);
      if (amount !== 0) flows.push({ asOf: day, amountMinor: weigh(amount, bps) });
    }
  }

  let incomeMinor = 0;
  const { rows: earned } = await tx.execute<{ account_id: string; amount_minor: string }>(sql`
    SELECT account_id, sum(amount_minor)::text AS amount_minor FROM investment_transactions
    WHERE account_id = ANY (${idArray}) AND type IN ('dividend', 'interest')
      AND date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1`);
  for (const r of earned) incomeMinor += weigh(Number(r.amount_minor), weight.get(r.account_id)!);

  // The accounts' values added up, on each day any of them changed (from the day before the
  // range, carried forward).
  const days = [...new Set([...balances.values()].flatMap((b) => b.map((p) => p.asOf)))].sort();
  const opening = prevDay(from);
  const values: PerformanceValue[] = [];
  const cursor = new Map<string, number>();
  for (const day of days) {
    let total = 0;
    for (const [id, points] of balances) {
      let i = cursor.get(id) ?? 0;
      while (i < points.length && points[i]!.asOf <= day) i++;
      cursor.set(id, i);
      if (i > 0) total += weigh(points[i - 1]!.valueMinor, weight.get(id)!);
    }
    // Only the last day before the range matters of the days before it.
    if (day < opening && values.length) values[0] = { asOf: day, valueMinor: total };
    else values.push({ asOf: day, valueMinor: total });
  }
  // Realized gains: each account's sells against its lots, security by security.
  const rows = await tx
    .select({ t: investmentTransactions, currency: securities.currency })
    .from(investmentTransactions)
    .innerJoin(securities, eq(securities.id, investmentTransactions.securityId))
    .where(inArray(investmentTransactions.accountId, ids))
    .orderBy(asc(investmentTransactions.date), asc(investmentTransactions.createdAt));
  const bySecurity = new Map<
    string,
    { accountId: string; currency: string; list: LotTransaction[] }
  >();
  for (const { t, currency } of rows) {
    const key = `${t.accountId}|${t.securityId}`;
    const group = bySecurity.get(key) ?? { accountId: t.accountId, currency, list: [] };
    group.list.push({
      id: t.id,
      date: t.date,
      type: t.type,
      quantity: t.quantity === null ? null : Number(t.quantity),
      price: t.price === null ? null : Number(t.price),
      amountMinor: t.amountMinor,
      feesMinor: t.feesMinor,
    });
    bySecurity.set(key, group);
  }
  const realized: PerformanceInputs['realized'] = [];
  for (const g of bySecurity.values()) {
    if (!g.list.some((t) => t.type === 'sell')) continue;
    const bps = weight.get(g.accountId)!;
    for (const r of replayLots(g.list, 10 ** minorUnitExponent(g.currency)).realized) {
      if (r.date > to) continue;
      realized.push({
        date: r.date,
        gainMinor: r.gainMinor === null ? null : weigh(r.gainMinor, bps),
      });
    }
  }

  const firstHeld = [...valuedFrom.values()].sort()[0] ?? null;
  return { values, flows, incomeMinor, counted: ids, firstHeld, realized };
}
