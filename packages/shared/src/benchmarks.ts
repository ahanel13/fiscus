// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';

// Benchmarks (#147, investments walkthrough §2): what a portfolio's time-weighted return is
// compared with. A few index funds, chosen once (VT, the whole world, by default), or a 60/40
// mix of world stocks and US bonds. The worker fetches their daily closes with everything held
// (they're public tickers: asking reveals nothing), so a benchmark's history starts the day the
// server first fetched it; before that it isn't compared.

export const BENCHMARKS = {
  VT: { label: 'World stocks (VT)', weights: { VT: 1 } },
  VTI: { label: 'US stocks (VTI)', weights: { VTI: 1 } },
  SPY: { label: 'S&P 500 (SPY)', weights: { SPY: 1 } },
  '60_40': { label: '60% world stocks, 40% US bonds', weights: { VT: 0.6, BND: 0.4 } },
} as const satisfies Record<string, { label: string; weights: Record<string, number> }>;
export type Benchmark = keyof typeof BENCHMARKS;
export const benchmarkSchema = z.enum(Object.keys(BENCHMARKS) as [Benchmark, ...Benchmark[]]);
export const DEFAULT_BENCHMARK: Benchmark = 'VT';

/** Every ticker a benchmark needs: what the worker fetches besides what's held. */
export const BENCHMARK_TICKERS = [
  ...new Set(Object.values(BENCHMARKS).flatMap((b) => Object.keys(b.weights))),
].sort();

/**
 * A benchmark's return between two days, from its tickers' closes (oldest first): each ticker's
 * close on the last day against its close on or before the first, weighted (a mix held as it
 * started, not rebalanced). Null when a ticker has no close on or before the first day.
 */
export function benchmarkReturn(
  benchmark: Benchmark,
  closes: ReadonlyMap<string, readonly { asOf: string; close: number }[]>,
  from: string,
  to: string,
): number | null {
  let total = 0;
  for (const [ticker, weight] of Object.entries(BENCHMARKS[benchmark].weights)) {
    const list = closes.get(ticker) ?? [];
    const start = [...list].reverse().find((c) => c.asOf <= from);
    const end = [...list].reverse().find((c) => c.asOf <= to);
    if (!start || !end || start.close <= 0) return null;
    total += weight * (end.close / start.close - 1);
  }
  return total;
}

/** The first day every one of a benchmark's tickers has a close: when it can start. */
export function benchmarkStart(
  benchmark: Benchmark,
  closes: ReadonlyMap<string, readonly { asOf: string; close: number }[]>,
): string | null {
  let start: string | null = null;
  for (const ticker of Object.keys(BENCHMARKS[benchmark].weights)) {
    const first = closes.get(ticker)?.[0]?.asOf;
    if (!first) return null;
    if (!start || first > start) start = first;
  }
  return start;
}
