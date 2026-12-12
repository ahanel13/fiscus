// SPDX-License-Identifier: AGPL-3.0-or-later

// Investment performance over a range (#144, investments walkthrough §1, I2, I3). From a value
// each day (carried forward between changes) and the money that moved in or out:
// - the change in value, split into what was put in and what the market did (I3);
// - the time-weighted return, what the investments did whatever was added or taken out (I2):
//   each calendar month's Modified Dietz return, chained. A month is long enough that a deposit
//   and the balance that shows it landing a day or two apart don't read as a loss and a gain;
// - the money-weighted return, what the money in it earned, timing included: the rate that
//   grows the starting value and each flow to the ending value.
// Flows are taken at the start of their day; values are each day's end.

export interface PerformanceValue {
  asOf: string;
  valueMinor: number;
}

export interface PerformanceFlow {
  asOf: string;
  /** Money in (positive) or out (negative). */
  amountMinor: number;
}

export interface PerformanceResult {
  /** The value at the end of the day before the range. */
  startValueMinor: number;
  endValueMinor: number;
  /** What was put in, less what was taken out, during the range. */
  contributedMinor: number;
  /** The rest of the change: what the market did. */
  marketMinor: number;
  /** Time-weighted return over the range (0.05 is 5%); null when nothing was invested. */
  timeWeighted: number | null;
  /** Money-weighted return over the range; null when it can't be worked out. */
  moneyWeighted: number | null;
  /** The same, a year at a time, for a range of a year or more. */
  annualized: { timeWeighted: number | null; moneyWeighted: number | null } | null;
  /**
   * The value, and the start value plus what was put in since, on each day either changed (and
   * the range's first and last days): the chart's two lines. The gap between them is the market.
   */
  series: { asOf: string; valueMinor: number; contributedMinor: number }[];
}

const DAY = 86_400_000;
const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY;
const iso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/**
 * Performance from `from` through `to`. `values` are oldest first and may start before the range
 * (the last one before it is the starting value); `flows` are in any order, and those outside the
 * range are ignored.
 */
export function performance(
  values: readonly PerformanceValue[],
  flows: readonly PerformanceFlow[],
  from: string,
  to: string,
): PerformanceResult {
  const start = dayNumber(from);
  const end = dayNumber(to);
  const length = end - start + 1;
  // The value at the end of each day, from the day before the range through its last day.
  const value = new Array<number>(length + 1).fill(0);
  let i = 0;
  let carried = 0;
  for (let d = start - 1; d <= end; d++) {
    while (i < values.length && dayNumber(values[i]!.asOf) <= d) carried = values[i++]!.valueMinor;
    value[d - start + 1] = carried;
  }
  const flow = new Array<number>(length).fill(0);
  for (const f of flows) {
    const d = dayNumber(f.asOf);
    if (d >= start && d <= end) flow[d - start] = flow[d - start]! + f.amountMinor;
  }
  const startValueMinor = value[0]!;
  const endValueMinor = value[length]!;
  const contributedMinor = flow.reduce((s, f) => s + f, 0);

  // Each month (clipped to the range): Modified Dietz, then chained.
  let growth = 1;
  let counted = false;
  for (let p = 0; p < length;) {
    const date = new Date((start + p) * DAY);
    const monthEnd = dayNumber(
      new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0))
        .toISOString()
        .slice(0, 10),
    );
    const q = Math.min(monthEnd - start, length - 1);
    const days = q - p + 1;
    const v0 = value[p]!;
    const v1 = value[q + 1]!;
    let net = 0;
    let weighted = 0;
    for (let d = p; d <= q; d++) {
      net += flow[d]!;
      weighted += (flow[d]! * (q - d + 1)) / days;
    }
    const base = v0 + weighted;
    if (base > 0) {
      growth *= 1 + (v1 - v0 - net) / base;
      counted = true;
    }
    p = q + 1;
  }
  const timeWeighted = counted ? growth - 1 : null;
  const moneyWeighted = irr(startValueMinor, flow, endValueMinor);
  const yearly = (r: number | null) =>
    r === null || r <= -1 ? null : (1 + r) ** (365 / length) - 1;

  const series: PerformanceResult['series'] = [];
  let contributed = startValueMinor;
  for (let d = 0; d < length; d++) {
    contributed += flow[d]!;
    const last = series.at(-1);
    const v = value[d + 1]!;
    if (
      d === 0 ||
      d === length - 1 ||
      last?.valueMinor !== v ||
      last.contributedMinor !== contributed
    ) {
      series.push({ asOf: iso(start + d), valueMinor: v, contributedMinor: contributed });
    }
  }

  return {
    startValueMinor,
    endValueMinor,
    contributedMinor,
    marketMinor: endValueMinor - startValueMinor - contributedMinor,
    timeWeighted,
    moneyWeighted,
    annualized:
      length >= 365
        ? { timeWeighted: yearly(timeWeighted), moneyWeighted: yearly(moneyWeighted) }
        : null,
    series,
  };
}

/**
 * The money-weighted return over the whole period: the daily rate at which the starting value
 * and each day's flow (at the start of its day) grow to the ending value, compounded over the
 * period. Null when nothing was invested, or no rate does it.
 */
function irr(startValue: number, flow: readonly number[], endValue: number): number | null {
  const n = flow.length;
  if (startValue === 0 && flow.every((f) => f === 0)) return null;
  // What everything put in would be worth at the end, at a daily rate r, less what it is worth.
  const gap = (r: number) => {
    let total = startValue * (1 + r) ** n;
    for (let d = 0; d < n; d++) if (flow[d] !== 0) total += flow[d]! * (1 + r) ** (n - d);
    return total - endValue;
  };
  // Searched as the period's whole growth, from a 99.99% loss to ten-thousandfold, in log space:
  // a daily rate overflows over ten years.
  const rateFor = (logGrowth: number) => Math.exp(logGrowth / n) - 1;
  let lo = Math.log(1e-4);
  let hi = Math.log(1e4);
  const gLo = gap(rateFor(lo));
  const gHi = gap(rateFor(hi));
  if (!Number.isFinite(gLo) || !Number.isFinite(gHi) || Math.sign(gLo) === Math.sign(gHi)) {
    return null;
  }
  for (let k = 0; k < 200 && hi - lo > 1e-12; k++) {
    const mid = (lo + hi) / 2;
    if (Math.sign(gap(rateFor(mid))) === Math.sign(gLo)) lo = mid;
    else hi = mid;
  }
  return Math.exp((lo + hi) / 2) - 1;
}
