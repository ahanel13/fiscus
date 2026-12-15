// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { BENCHMARK_TICKERS, benchmarkReturn, benchmarkStart } from './benchmarks.js';

const closes = new Map([
  [
    'VT',
    [
      { asOf: '2026-03-02', close: 100 },
      { asOf: '2026-03-31', close: 110 },
    ],
  ],
  [
    'BND',
    [
      { asOf: '2026-03-10', close: 70 },
      { asOf: '2026-03-31', close: 71.4 },
    ],
  ],
]);

describe('benchmarks (#147)', () => {
  it('compares with an index fund’s closes, from the close on or before the first day', () => {
    expect(benchmarkReturn('VT', closes, '2026-03-05', '2026-03-31')).toBeCloseTo(0.1, 10);
    expect(benchmarkReturn('VT', closes, '2026-03-01', '2026-03-31')).toBeNull();
  });

  it('weighs a 60/40 mix as it started, from when both have prices', () => {
    expect(benchmarkStart('60_40', closes)).toBe('2026-03-10');
    expect(benchmarkReturn('60_40', closes, '2026-03-10', '2026-03-31')).toBeCloseTo(
      0.6 * 0.1 + 0.4 * 0.02,
      10,
    );
  });

  it('asks the worker for each ticker once', () => {
    expect(BENCHMARK_TICKERS).toEqual(['BND', 'SPY', 'VT', 'VTI']);
  });
});
