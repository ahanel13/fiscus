// SPDX-License-Identifier: AGPL-3.0-or-later
import { nextDay } from './holdings-value.js';

// A value set by hand, moved by its trend between updates (#152, investments walkthrough I13): a
// home appreciating 3% a year, a car depreciating 15%. Each value set is an anchor; the days after
// it, up to the next one or today, grow (or shrink) from it, compounded daily. The anchors are
// never changed: a value set is yours.

export interface TrendAnchor {
  asOf: string;
  amountMinor: number;
}

/** Days between two `YYYY-MM-DD` dates. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The value on each day after an anchor (anchors oldest first), up to the next anchor or
 * `today`. `bps` is the yearly change in basis points: +300 is 3% a year.
 */
export function trendDays(
  anchors: readonly TrendAnchor[],
  bps: number,
  today: string,
): { asOf: string; balanceMinor: number }[] {
  const out: { asOf: string; balanceMinor: number }[] = [];
  const rate = 1 + bps / 10_000;
  if (rate <= 0) return out;
  for (const [i, a] of anchors.entries()) {
    const end = anchors[i + 1]?.asOf;
    for (let day = nextDay(a.asOf); day <= today && (end === undefined || day < end);) {
      const value = Math.round(a.amountMinor * rate ** (daysBetween(a.asOf, day) / 365));
      out.push({ asOf: day, balanceMinor: value });
      day = nextDay(day);
    }
  }
  return out;
}
