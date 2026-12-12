// SPDX-License-Identifier: AGPL-3.0-or-later
import { accounts, type Executor } from '@fiscus/db';
import { holdingsMarketChanges, type PerformanceFlow, type PerformanceValue } from '@fiscus/domain';
import { inArray, sql } from 'drizzle-orm';
import { holdingsValuedFromMany, loadHoldings } from './holdings-value.js';

// What investment performance is worked out from (#144, investments walkthrough §1, I3): the
// accounts' value each day and the money that moved in or out, each account weighted by its
// share under the lens, as net worth weights it.
//
// The value is the account's balance, as net worth counts it. What moved in or out:
// - for an account valued from its holdings (#142), every change in its value that isn't the
//   market's: the market is what its holdings' prices did (`holdingsMarketChanges`), and the
//   rest is trades, transfers, cash, and a security priced for the first time;
// - otherwise (synced, or balances entered by hand), its transfers: transactions in a transfer
//   category, other than one-sided ones (a brokerage's buys and sells move money inside the
//   account), not excluded, not pending. Dividends and fees stay in what the market did.
// Two accounts in view moving money between them add up to nothing moved in or out.

export interface PerformanceAccount {
  id: string;
  /** Its share under the lens, in basis points (10000 is all of it). */
  weightBps: number;
}

export interface PerformanceInputs {
  values: PerformanceValue[];
  flows: PerformanceFlow[];
  /** Dividends and interest during the range. */
  incomeMinor: number;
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
  if (list.length === 0) return { values: [], flows: [], incomeMinor: 0 };
  const ids = list.map((a) => a.id);
  const weight = new Map(list.map((a) => [a.id, a.weightBps]));
  const idArray = sql`${sql.param(ids)}::uuid[]`;

  // Each account's balances, oldest first.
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
    const own = balances.get(r.account_id) ?? [];
    own.push({ asOf: r.as_of, valueMinor: Number(r.balance_minor) });
    balances.set(r.account_id, own);
  }

  // Accounts valued from their holdings, from their first trade on.
  const valuedFrom = await holdingsValuedFromMany(tx, today, ids);
  const market = new Map<string, Map<string, number>>();
  if (valuedFrom.size) {
    const held = [...valuedFrom.keys()];
    const { trades, pricing } = await loadHoldings(tx, held, today);
    const currencies = new Map(
      (
        await tx
          .select({ id: accounts.id, currency: accounts.currency })
          .from(accounts)
          .where(inArray(accounts.id, held))
      ).map((a) => [a.id, a.currency]),
    );
    const through = to < today ? to : today;
    for (const id of held) {
      const changes = holdingsMarketChanges(
        trades.get(id) ?? [],
        pricing,
        currencies.get(id)!,
        through,
      );
      market.set(id, new Map(changes.map((c) => [c.asOf, c.marketMinor])));
    }
  }

  const flows: PerformanceFlow[] = [];
  for (const [id, first] of valuedFrom) {
    const bps = weight.get(id)!;
    const points = balances.get(id) ?? [];
    const moves = market.get(id) ?? new Map<string, number>();
    const start = first > from ? first : from;
    // The change each day from the day before, for the days it changed, from `start` on.
    const changes = new Map<string, number>();
    let before = 0;
    for (const p of points) {
      if (p.asOf >= start) changes.set(p.asOf, (changes.get(p.asOf) ?? 0) + p.valueMinor - before);
      before = p.valueMinor;
    }
    for (const day of new Set([...changes.keys(), ...moves.keys()])) {
      if (day < start || day > to) continue;
      const amount = (changes.get(day) ?? 0) - (moves.get(day) ?? 0);
      if (amount !== 0) flows.push({ asOf: day, amountMinor: weigh(amount, bps) });
    }
  }

  // Transfers, and dividends and interest, from the ledger. A holdings-valued account's
  // transfers only count before its holdings value it: after, its value says what moved.
  const { rows: ledger } = await tx.execute<{
    account_id: string;
    day: string;
    kind: string;
    amount_minor: string;
  }>(sql`
    SELECT t.account_id, t.effective_date::text AS day, g.kind::text AS kind,
           sum(t.amount_minor)::text AS amount_minor
    FROM transactions t
    JOIN categories c ON c.id = t.category_id
    JOIN category_groups g ON g.id = c.group_id
    WHERE t.account_id = ANY (${idArray})
      AND t.deleted_at IS NULL AND NOT t.excluded AND NOT t.pending
      AND t.effective_date BETWEEN ${from}::date AND ${to}::date
      AND ((g.kind = 'transfer' AND NOT c.one_sided) OR g.kind = 'income')
    GROUP BY 1, 2, 3`);
  let incomeMinor = 0;
  for (const r of ledger) {
    const amount = weigh(Number(r.amount_minor), weight.get(r.account_id)!);
    if (r.kind === 'income') {
      incomeMinor += amount;
      continue;
    }
    const held = valuedFrom.get(r.account_id);
    if (held !== undefined && r.day >= held) continue;
    flows.push({ asOf: r.day, amountMinor: amount });
  }
  const { rows: earned } = await tx.execute<{ account_id: string; amount_minor: string }>(sql`
    SELECT account_id, sum(amount_minor)::text AS amount_minor FROM investment_transactions
    WHERE account_id = ANY (${idArray}) AND type IN ('dividend', 'interest')
      AND date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1`);
  for (const r of earned) incomeMinor += weigh(Number(r.amount_minor), weight.get(r.account_id)!);

  // The accounts' values added up, on each day any of them changed (from the day before the
  // range, carried forward).
  const days = [...new Set(snaps.map((r) => r.as_of))].sort();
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
  return { values, flows, incomeMinor };
}
