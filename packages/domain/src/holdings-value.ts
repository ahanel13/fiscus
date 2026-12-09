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
  /** Shares in or out (sign ignored: the type says which); for a split, its ratio. */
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
  const first = trades[0]?.date;
  if (first === undefined || first > today) return [];
  const held = new Map<string, number>();
  const traded = new Map<string, { price: number; asOf: string }>();
  const nextClose = new Map<string, number>();
  const points: ValuePoint[] = [];
  let t = 0;
  for (let day = first; day <= today; day = nextDay(day)) {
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
          const last = traded.get(x.securityId);
          if (last) traded.set(x.securityId, { price: last.price / ratio, asOf: last.asOf });
          break;
        }
        default:
          break;
      }
      if (x.price !== null && (x.type === 'buy' || x.type === 'sell')) {
        traded.set(x.securityId, { price: x.price, asOf: x.date });
      }
    }
    let value = 0;
    for (const [id, quantity] of held) {
      const s = securities.get(id);
      if (!s || s.currency !== accountCurrency || quantity === 0) continue;
      const price = priceOn(id, s, day, traded.get(id), nextClose);
      if (price !== null) value += Math.round(quantity * price * s.minorPerUnit);
    }
    if (points.at(-1)?.valueMinor !== value || day === today) {
      points.push({ asOf: day, valueMinor: value });
    }
  }
  return points;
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
