// SPDX-License-Identifier: AGPL-3.0-or-later

// Lots and holdings from investment transactions (#142, investments walkthrough I4, I5): for an
// account entered by hand, what it holds of a security, and what that cost, is worked out from
// its buys, sells, splits and transfers, first in, first out. A cost that isn't known (a transfer
// in with no price) leaves the basis unknown, never guessed.

export type LotTransactionType =
  | 'buy'
  | 'sell'
  | 'split'
  | 'transfer_in'
  | 'transfer_out'
  | 'dividend'
  | 'interest'
  | 'fee'
  | 'cash'
  | 'other';

export interface LotTransaction {
  id: string;
  date: string;
  type: LotTransactionType;
  /** Shares in (positive) or out (negative); for a split, its ratio (2 for 2-for-1). */
  quantity: number | null;
  price: number | null;
  /** Cash effect, signed, minor units: a buy is negative. */
  amountMinor: number;
  feesMinor: number;
}

export interface Lot {
  transactionId: string;
  acquiredOn: string;
  quantity: number;
  remaining: number;
  /** What the whole lot cost, fees included, minor units; null when unknown. */
  costMinor: number | null;
}

export interface LotResult {
  lots: Lot[];
  quantity: number;
  /** What's still held cost; null when any of it is unknown (I4). */
  costBasisMinor: number | null;
  /** The last trade's price and day, to value it until there are prices (#143). */
  price: number | null;
  priceAsOf: string | null;
  /** Shares sold that weren't there to sell: more than was held. */
  oversold: number;
  /**
   * Each sell's realized gain (#144): what it brought, less what the shares it sold cost, first
   * in, first out. Null when any of that cost isn't known, or it sold more than was held (I4).
   */
  realized: { transactionId: string; date: string; gainMinor: number | null }[];
}

/** Ten decimal places, as numeric(28,10) keeps them. */
const q = (n: number) => Math.round(n * 1e10) / 1e10;

/**
 * Replays one account's transactions in one security, oldest first (same day: in the order
 * given), into its lots and what it holds now.
 */
export function replayLots(
  transactions: readonly LotTransaction[],
  /** Minor units in one unit of the security's currency: 100 for USD, 1 for JPY. */
  minorPerUnit = 100,
): LotResult {
  const lots: Lot[] = [];
  let price: number | null = null;
  let priceAsOf: string | null = null;
  let oversold = 0;
  const realized: LotResult['realized'] = [];
  for (const t of transactions) {
    const qty = Math.abs(t.quantity ?? 0);
    if (t.price !== null && (t.type === 'buy' || t.type === 'sell')) {
      price = t.price;
      priceAsOf = t.date;
    }
    switch (t.type) {
      case 'buy':
      case 'transfer_in': {
        if (qty === 0) break;
        const cost =
          t.type === 'buy'
            ? Math.abs(t.amountMinor) > 0
              ? Math.abs(t.amountMinor)
              : t.price !== null
                ? Math.round(qty * t.price * minorPerUnit) + t.feesMinor
                : null
            : t.price !== null
              ? Math.round(qty * t.price * minorPerUnit)
              : null;
        lots.push({
          transactionId: t.id,
          acquiredOn: t.date,
          quantity: q(qty),
          remaining: q(qty),
          costMinor: cost,
        });
        break;
      }
      case 'sell':
      case 'transfer_out': {
        let left = qty;
        let cost: number | null = 0;
        for (const lot of lots) {
          if (left <= 0) break;
          const take = Math.min(lot.remaining, left);
          if (take > 0) {
            cost =
              cost === null || lot.costMinor === null
                ? null
                : cost + (lot.costMinor * take) / lot.quantity;
          }
          lot.remaining = q(lot.remaining - take);
          left = q(left - take);
        }
        if (left > 0) oversold = q(oversold + left);
        if (t.type === 'sell') {
          // What it brought, fees out: the cash it put in, or its shares at its price.
          const proceeds =
            t.amountMinor > 0
              ? t.amountMinor
              : t.price !== null
                ? Math.round(qty * t.price * minorPerUnit) - t.feesMinor
                : null;
          realized.push({
            transactionId: t.id,
            date: t.date,
            gainMinor:
              proceeds === null || cost === null || left > 0 ? null : proceeds - Math.round(cost),
          });
        }
        break;
      }
      case 'split': {
        const ratio = t.quantity ?? 1;
        if (ratio <= 0) break;
        for (const lot of lots) {
          lot.quantity = q(lot.quantity * ratio);
          lot.remaining = q(lot.remaining * ratio);
        }
        if (price !== null) price = price / ratio;
        break;
      }
      case 'dividend':
      case 'interest':
      case 'fee':
      case 'other': {
        // Income into or out of an imported account's cash (#142): its units, signed.
        const units = t.quantity ?? 0;
        if (units > 0) {
          lots.push({
            transactionId: t.id,
            acquiredOn: t.date,
            quantity: q(units),
            remaining: q(units),
            costMinor: Math.round(units * (t.price ?? 1) * minorPerUnit),
          });
        } else if (units < 0) {
          let left = -units;
          for (const lot of lots) {
            if (left <= 0) break;
            const take = Math.min(lot.remaining, left);
            lot.remaining = q(lot.remaining - take);
            left = q(left - take);
          }
          if (left > 0) oversold = q(oversold + left);
        }
        break;
      }
      default:
        break;
    }
  }
  const open = lots.filter((l) => l.remaining > 0);
  const quantity = q(open.reduce((s, l) => s + l.remaining, 0));
  const unknown = open.some((l) => l.costMinor === null);
  const costBasisMinor = unknown
    ? null
    : open.reduce((s, l) => s + Math.round((l.costMinor ?? 0) * (l.remaining / l.quantity)), 0);
  return { lots, quantity, costBasisMinor, price, priceAsOf, oversold, realized };
}
