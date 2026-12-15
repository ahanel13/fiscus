// SPDX-License-Identifier: AGPL-3.0-or-later

// What an investment account entered by hand was worth, day by day (#142, investments walkthrough
// I16): what it held each day, from its trades, at that day's price. The price is the one set by
// hand from its day on; before that, the newer of the server's last close and the last trade's
// price (a close wins a tie), as the Investments page values it. A security with no price yet,
// or in another currency than the account's, isn't counted: never guessed.

export interface ValuedTrade {
  securityId: string;
  date: string;
  type: string;
  /**
   * Shares in or out (sign ignored: the type says which); for a split, its ratio. For income on
   * cash (a dividend, interest, a fee or other paid in or out of an imported account's cash,
   * #142), the units of cash, signed: it changes what's held, and it's the market's.
   */
  quantity: number | null;
  price: number | null;
}

export interface SecurityPricing {
  currency: string;
  /** Minor units in one unit of its currency: 100 for USD. */
  minorPerUnit: number;
  manualPrice: number | null;
  manualPriceAsOf: string | null;
  /** Uninvested cash: always worth 1 a unit. */
  cash?: boolean;
  /** The server's closes for its ticker, oldest first. */
  closes: readonly { asOf: string; close: number }[];
}

export interface ValuePoint {
  asOf: string;
  valueMinor: number;
}

const q = (n: number) => Math.round(n * 1e10) / 1e10;

/** The next day of a `YYYY-MM-DD` date. */
export function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * The account's value on each day its value changed, from its first trade through `today`
 * (`today` always included). Trades are oldest first; the same day, in the order given. Days in
 * between carry the one before forward, as balances do everywhere (ADR 0011).
 */
export function holdingsValueHistory(
  trades: readonly ValuedTrade[],
  securities: ReadonlyMap<string, SecurityPricing>,
  accountCurrency: string,
  today: string,
): ValuePoint[] {
  const points: ValuePoint[] = [];
  walkHoldings(trades, securities, accountCurrency, today, (day, value) => {
    if (points.at(-1)?.valueMinor !== value || day === today) {
      points.push({ asOf: day, valueMinor: value });
    }
  });
  return points;
}

/**
 * What the market did to the account each day (#144, investments walkthrough I3): the change in
 * value of what it held the day before (a split carried through), at that day's price against the
 * day before's, and a buy or sell's own price against the day's. Only days it moved are listed.
 * The rest of a day's change is money or shares moving in or out: a buy at what it cost, a sell
 * at what it brought, transfers, cash, and a security valued for the first time.
 */
export function holdingsMarketChanges(
  trades: readonly ValuedTrade[],
  securities: ReadonlyMap<string, SecurityPricing>,
  accountCurrency: string,
  today: string,
): { asOf: string; marketMinor: number }[] {
  const out: { asOf: string; marketMinor: number }[] = [];
  walkHoldings(trades, securities, accountCurrency, today, (day, _value, market) => {
    if (market !== 0) out.push({ asOf: day, marketMinor: market });
  });
  return out;
}

/** Walks the days from the first trade through `today`: each day's value and market change. */
function walkHoldings(
  trades: readonly ValuedTrade[],
  securities: ReadonlyMap<string, SecurityPricing>,
  accountCurrency: string,
  today: string,
  visit: (day: string, valueMinor: number, marketMinor: number) => void,
): void {
  const first = trades[0]?.date;
  if (first === undefined || first > today) return;
  const held = new Map<string, number>();
  const traded = new Map<string, { price: number; asOf: string }>();
  const nextClose = new Map<string, number>();
  /** Each security's value at the end of the day before, when it had a price. */
  let before = new Map<string, number>();
  let t = 0;
  for (let day = first; day <= today; day = nextDay(day)) {
    // What was held at the end of the day before, carried through today's splits: what the
    // market moved. Buys, sells and transfers are money in or out, not the market.
    const carried = new Map(held);
    /** Today's buys and sells at their own price: they move in or out at it, not at the close. */
    const dealt: { id: string; quantity: number; price: number }[] = [];
    /** Today's income paid into or out of cash: held, and the market's, not money in or out. */
    const earned: { id: string; quantity: number }[] = [];
    for (; t < trades.length && trades[t]!.date <= day; t++) {
      const x = trades[t]!;
      const qty = Math.abs(x.quantity ?? 0);
      const had = held.get(x.securityId) ?? 0;
      switch (x.type) {
        case 'buy':
        case 'transfer_in':
          held.set(x.securityId, q(had + qty));
          break;
        case 'sell':
        case 'transfer_out':
          held.set(x.securityId, Math.max(0, q(had - qty)));
          break;
        case 'split': {
          const ratio = x.quantity ?? 1;
          if (ratio <= 0) break;
          held.set(x.securityId, q(had * ratio));
          const c = carried.get(x.securityId);
          if (c !== undefined) carried.set(x.securityId, q(c * ratio));
          const last = traded.get(x.securityId);
          if (last) traded.set(x.securityId, { price: last.price / ratio, asOf: last.asOf });
          break;
        }
        case 'dividend':
        case 'interest':
        case 'fee':
        case 'other':
          if (x.quantity) {
            held.set(x.securityId, q(had + x.quantity));
            earned.push({ id: x.securityId, quantity: x.quantity });
          }
          break;
        default:
          break;
      }
      if (x.price !== null && (x.type === 'buy' || x.type === 'sell')) {
        traded.set(x.securityId, { price: x.price, asOf: x.date });
        dealt.push({
          id: x.securityId,
          quantity: x.type === 'buy' ? qty : -Math.min(qty, had),
          price: x.price,
        });
      }
    }
    let value = 0;
    let market = 0;
    const now = new Map<string, number>();
    for (const id of new Set([...held.keys(), ...carried.keys()])) {
      const s = securities.get(id);
      if (!s || s.currency !== accountCurrency) continue;
      const price = priceOn(id, s, day, traded.get(id), nextClose);
      if (price === null) continue;
      const quantity = held.get(id) ?? 0;
      const v = Math.round(quantity * price * s.minorPerUnit);
      if (quantity !== 0) value += v;
      now.set(id, v);
      const was = before.get(id);
      const c = carried.get(id) ?? 0;
      if (was !== undefined && c !== 0) market += Math.round(c * price * s.minorPerUnit) - was;
    }
    // A buy below the day's price gained the difference that day; a sell above it, likewise.
    for (const d of dealt) {
      const s = securities.get(d.id);
      if (!s || s.currency !== accountCurrency || !now.has(d.id)) continue;
      const price = priceOn(d.id, s, day, traded.get(d.id), nextClose);
      if (price !== null) market += Math.round(d.quantity * (price - d.price) * s.minorPerUnit);
    }
    for (const e of earned) {
      const s = securities.get(e.id);
      if (!s || s.currency !== accountCurrency || !now.has(e.id)) continue;
      const price = priceOn(e.id, s, day, traded.get(e.id), nextClose);
      if (price !== null) market += Math.round(e.quantity * price * s.minorPerUnit);
    }
    before = now;
    visit(day, value, market);
  }
}

/** A security's price on `day`. Days only move forward, so `cursor` walks its closes once. */
function priceOn(
  id: string,
  s: SecurityPricing,
  day: string,
  traded: { price: number; asOf: string } | undefined,
  cursor: Map<string, number>,
): number | null {
  if (s.cash) return 1;
  if (s.manualPrice !== null && s.manualPriceAsOf !== null && s.manualPriceAsOf <= day) {
    return s.manualPrice;
  }
  let i = cursor.get(id) ?? 0;
  while (i < s.closes.length && s.closes[i]!.asOf <= day) i++;
  cursor.set(id, i);
  const close = i > 0 ? s.closes[i - 1]! : undefined;
  if (close && (!traded || close.asOf >= traded.asOf)) return close.close;
  return traded?.price ?? null;
}
