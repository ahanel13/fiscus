// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { holdingsMarketChanges, type SecurityPricing } from './holdings-value.js';
import { performance } from './performance.js';

describe('performance (#144, I2, I3)', () => {
  it('splits the change into what was put in and what the market did', () => {
    const r = performance(
      [
        { asOf: '2026-01-31', valueMinor: 100_000 },
        { asOf: '2026-02-10', valueMinor: 150_000 },
        { asOf: '2026-02-28', valueMinor: 160_000 },
      ],
      [{ asOf: '2026-02-10', amountMinor: 50_000 }],
      '2026-02-01',
      '2026-02-28',
    );
    expect(r.startValueMinor).toBe(100_000);
    expect(r.endValueMinor).toBe(160_000);
    expect(r.contributedMinor).toBe(50_000);
    expect(r.marketMinor).toBe(10_000);
    expect(r.annualized).toBeNull();
  });

  it('never counts a withdrawal as a loss', () => {
    const r = performance(
      [
        { asOf: '2026-01-31', valueMinor: 100_000 },
        { asOf: '2026-02-15', valueMinor: 40_000 },
      ],
      [{ asOf: '2026-02-15', amountMinor: -60_000 }],
      '2026-02-01',
      '2026-02-28',
    );
    expect(r.marketMinor).toBe(0);
    expect(r.timeWeighted).toBeCloseTo(0, 10);
    expect(r.moneyWeighted).toBeCloseTo(0, 10);
  });

  it('chains months, so a deposit before a fall doesn’t change what the investments did', () => {
    // January +10% on 1,000; a 10,000 deposit on Feb 1; February −10%.
    const r = performance(
      [
        { asOf: '2025-12-31', valueMinor: 100_000 },
        { asOf: '2026-01-31', valueMinor: 110_000 },
        { asOf: '2026-02-01', valueMinor: 1_110_000 },
        { asOf: '2026-02-28', valueMinor: 999_000 },
      ],
      [{ asOf: '2026-02-01', amountMinor: 1_000_000 }],
      '2026-01-01',
      '2026-02-28',
    );
    expect(r.timeWeighted).toBeCloseTo(1.1 * 0.9 - 1, 6);
    // The money in it mostly saw February's fall.
    expect(r.moneyWeighted!).toBeLessThan(-0.05);
    expect(r.marketMinor).toBe(999_000 - 100_000 - 1_000_000);
  });

  it('gives a deposit the part of its month it was invested', () => {
    // 1,000 to start; 1,000 more mid-month; ends at 2,100. Modified Dietz: 100 / (1,000 + ~1,000·16/31).
    const r = performance(
      [
        { asOf: '2026-02-28', valueMinor: 100_000 },
        { asOf: '2026-03-16', valueMinor: 200_000 },
        { asOf: '2026-03-31', valueMinor: 210_000 },
      ],
      [{ asOf: '2026-03-16', amountMinor: 100_000 }],
      '2026-03-01',
      '2026-03-31',
    );
    expect(r.timeWeighted).toBeCloseTo(10_000 / (100_000 + (100_000 * 16) / 31), 10);
  });

  it('starts from nothing: the first deposit is put in, not gained', () => {
    const r = performance(
      [
        { asOf: '2026-03-05', valueMinor: 500_000 },
        { asOf: '2026-03-31', valueMinor: 525_000 },
      ],
      [{ asOf: '2026-03-05', amountMinor: 500_000 }],
      '2026-03-01',
      '2026-03-31',
    );
    expect(r.startValueMinor).toBe(0);
    expect(r.contributedMinor).toBe(500_000);
    expect(r.marketMinor).toBe(25_000);
    expect(r.timeWeighted!).toBeGreaterThan(0.05);
    // 5% over the 27 days it was in, at that rate over the whole range.
    expect(r.moneyWeighted).toBeCloseTo(1.05 ** (31 / 27) - 1, 6);
  });

  it('has no return when nothing was invested', () => {
    const r = performance([], [], '2026-03-01', '2026-03-31');
    expect(r.timeWeighted).toBeNull();
    expect(r.moneyWeighted).toBeNull();
    expect(r.series).toEqual([
      { asOf: '2026-03-01', valueMinor: 0, contributedMinor: 0 },
      { asOf: '2026-03-31', valueMinor: 0, contributedMinor: 0 },
    ]);
  });

  it('annualizes a range of a year or more', () => {
    const r = performance(
      [
        { asOf: '2023-12-31', valueMinor: 100_000 },
        { asOf: '2025-12-31', valueMinor: 121_000 },
      ],
      [],
      '2024-01-01',
      '2025-12-31',
    );
    expect(r.timeWeighted).toBeCloseTo(0.21, 10);
    expect(r.moneyWeighted).toBeCloseTo(0.21, 8);
    expect(r.annualized!.timeWeighted).toBeCloseTo(1.21 ** (365 / 731) - 1, 10);
  });

  it('draws both lines from where the range starts, on each day either changes', () => {
    const r = performance(
      [
        { asOf: '2026-01-31', valueMinor: 100 },
        { asOf: '2026-02-03', valueMinor: 300 },
        { asOf: '2026-02-05', valueMinor: 320 },
      ],
      [{ asOf: '2026-02-03', amountMinor: 200 }],
      '2026-02-01',
      '2026-02-07',
    );
    expect(r.series).toEqual([
      { asOf: '2026-02-01', valueMinor: 100, contributedMinor: 100 },
      { asOf: '2026-02-03', valueMinor: 300, contributedMinor: 300 },
      { asOf: '2026-02-05', valueMinor: 320, contributedMinor: 300 },
      { asOf: '2026-02-07', valueMinor: 320, contributedMinor: 300 },
    ]);
  });
});

describe('holdingsMarketChanges (#144)', () => {
  const vti = (closes: { asOf: string; close: number }[]): SecurityPricing => ({
    currency: 'USD',
    minorPerUnit: 100,
    manualPrice: null,
    manualPriceAsOf: null,
    closes,
  });

  it('counts price moves on what was held, not buys or the first valuation', () => {
    const changes = holdingsMarketChanges(
      [
        { securityId: 'vti', date: '2026-03-02', type: 'transfer_in', quantity: 10, price: null },
        { securityId: 'vti', date: '2026-03-04', type: 'buy', quantity: 5, price: 102 },
      ],
      new Map([
        [
          'vti',
          vti([
            { asOf: '2026-03-02', close: 100 },
            { asOf: '2026-03-03', close: 101 },
            { asOf: '2026-03-04', close: 103 },
          ]),
        ],
      ]),
      'USD',
      '2026-03-05',
    );
    // Mar 3: 10 × +1. Mar 4: the 10 held before, +2, and the 5 bought at 102 closing at 103.
    expect(changes).toEqual([
      { asOf: '2026-03-03', marketMinor: 1_000 },
      { asOf: '2026-03-04', marketMinor: 2_500 },
    ]);
  });

  it('carries a split through, so it isn’t a move', () => {
    const changes = holdingsMarketChanges(
      [
        { securityId: 'vti', date: '2026-03-02', type: 'buy', quantity: 10, price: 100 },
        { securityId: 'vti', date: '2026-03-03', type: 'split', quantity: 2, price: null },
      ],
      new Map([
        [
          'vti',
          vti([
            { asOf: '2026-03-02', close: 100 },
            { asOf: '2026-03-03', close: 50 },
          ]),
        ],
      ]),
      'USD',
      '2026-03-03',
    );
    expect(changes).toEqual([]);
  });

  it('counts a buy at what it cost, not at the day’s close', () => {
    const changes = holdingsMarketChanges(
      [{ securityId: 'vti', date: '2026-03-02', type: 'buy', quantity: 10, price: 100 }],
      new Map([['vti', vti([{ asOf: '2026-03-02', close: 103 }])]]),
      'USD',
      '2026-03-02',
    );
    expect(changes).toEqual([{ asOf: '2026-03-02', marketMinor: 3_000 }]);
  });

  it('counts income paid into cash as the market, and a deposit as neither (#142)', () => {
    const cash: SecurityPricing = { ...vti([]), cash: true };
    const changes = holdingsMarketChanges(
      [
        { securityId: 'cash', date: '2026-03-02', type: 'transfer_in', quantity: 1000, price: 1 },
        { securityId: 'cash', date: '2026-03-03', type: 'dividend', quantity: 12.5, price: 1 },
        { securityId: 'cash', date: '2026-03-04', type: 'fee', quantity: -2, price: 1 },
      ],
      new Map([['cash', cash]]),
      'USD',
      '2026-03-04',
    );
    expect(changes).toEqual([
      { asOf: '2026-03-03', marketMinor: 1_250 },
      { asOf: '2026-03-04', marketMinor: -200 },
    ]);
  });

  it('counts the shares sold in the market of their last day', () => {
    const changes = holdingsMarketChanges(
      [
        { securityId: 'vti', date: '2026-03-02', type: 'buy', quantity: 10, price: 100 },
        { securityId: 'vti', date: '2026-03-03', type: 'sell', quantity: 10, price: 105 },
      ],
      new Map([['vti', vti([{ asOf: '2026-03-02', close: 100 }])]]),
      'USD',
      '2026-03-04',
    );
    expect(changes).toEqual([{ asOf: '2026-03-03', marketMinor: 5_000 }]);
  });
});
