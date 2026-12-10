// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  holdingsValueHistory,
  nextDay,
  type SecurityPricing,
  type ValuedTrade,
} from './holdings-value.js';

const usd = (over: Partial<SecurityPricing> = {}): SecurityPricing => ({
  currency: 'USD',
  minorPerUnit: 100,
  manualPrice: null,
  manualPriceAsOf: null,
  closes: [],
  ...over,
});
const trade = (over: Partial<ValuedTrade> & Pick<ValuedTrade, 'date' | 'type'>): ValuedTrade => ({
  securityId: 'vti',
  quantity: null,
  price: null,
  ...over,
});

describe('holdingsValueHistory (#142, I16)', () => {
  it('values what was held at the last trade’s price until a close is newer', () => {
    const points = holdingsValueHistory(
      [trade({ date: '2026-03-02', type: 'buy', quantity: 10, price: 200 })],
      new Map([
        [
          'vti',
          usd({
            closes: [
              { asOf: '2026-03-01', close: 190 },
              { asOf: '2026-03-04', close: 210 },
            ],
          }),
        ],
      ]),
      'USD',
      '2026-03-05',
    );
    expect(points).toEqual([
      { asOf: '2026-03-02', valueMinor: 200_000 },
      { asOf: '2026-03-04', valueMinor: 210_000 },
      { asOf: '2026-03-05', valueMinor: 210_000 },
    ]);
  });

  it('follows buys, sells and splits; a sell never goes below nothing', () => {
    const points = holdingsValueHistory(
      [
        trade({ date: '2026-01-01', type: 'buy', quantity: 10, price: 100 }),
        trade({ date: '2026-01-02', type: 'split', quantity: 2 }),
        trade({ date: '2026-01-03', type: 'sell', quantity: -5, price: 50 }),
        trade({ date: '2026-01-04', type: 'sell', quantity: 100, price: 60 }),
      ],
      new Map([['vti', usd()]]),
      'USD',
      '2026-01-04',
    );
    expect(points).toEqual([
      { asOf: '2026-01-01', valueMinor: 100_000 },
      // 20 shares at the split-adjusted 50: the same.
      { asOf: '2026-01-03', valueMinor: 75_000 },
      { asOf: '2026-01-04', valueMinor: 0 },
    ]);
  });

  it('uses a price set by hand from its day on', () => {
    const points = holdingsValueHistory(
      [trade({ date: '2026-02-01', type: 'buy', quantity: 2, price: 10 })],
      new Map([
        [
          'vti',
          usd({
            manualPrice: 15,
            manualPriceAsOf: '2026-02-03',
            closes: [{ asOf: '2026-02-04', close: 99 }],
          }),
        ],
      ]),
      'USD',
      '2026-02-04',
    );
    expect(points).toEqual([
      { asOf: '2026-02-01', valueMinor: 2_000 },
      { asOf: '2026-02-03', valueMinor: 3_000 },
      { asOf: '2026-02-04', valueMinor: 3_000 },
    ]);
  });

  it('leaves out what has no price, or is in another currency', () => {
    const points = holdingsValueHistory(
      [
        trade({ date: '2026-01-01', type: 'transfer_in', quantity: 3 }),
        trade({ securityId: 'eur', date: '2026-01-01', type: 'buy', quantity: 1, price: 50 }),
        trade({ securityId: 'jpy', date: '2026-01-01', type: 'buy', quantity: 1, price: 50 }),
      ],
      new Map([
        ['vti', usd()],
        ['eur', usd({ currency: 'EUR' })],
        ['jpy', usd({ currency: 'JPY', minorPerUnit: 1 })],
      ]),
      'JPY',
      '2026-01-01',
    );
    expect(points).toEqual([{ asOf: '2026-01-01', valueMinor: 50 }]);
  });

  it('has nothing to say before the first trade, or with none', () => {
    expect(holdingsValueHistory([], new Map(), 'USD', '2026-01-01')).toEqual([]);
    expect(
      holdingsValueHistory(
        [trade({ date: '2026-02-01', type: 'buy', quantity: 1, price: 1 })],
        new Map([['vti', usd()]]),
        'USD',
        '2026-01-31',
      ),
    ).toEqual([]);
  });

  it('steps days across months and leap years', () => {
    expect(nextDay('2028-02-28')).toBe('2028-02-29');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
  });

  it('counts cash at face value, whatever its trades say', () => {
    expect(
      holdingsValueHistory(
        [trade({ securityId: 'cash', date: '2026-01-01', type: 'transfer_in', quantity: 1234.56 })],
        new Map([['cash', usd({ cash: true, manualPrice: 9, manualPriceAsOf: '2026-01-01' })]]),
        'USD',
        '2026-01-01',
      ),
    ).toEqual([{ asOf: '2026-01-01', valueMinor: 123_456 }]);
  });
});
