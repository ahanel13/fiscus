// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Holding, InvestmentsOverview, SecurityType } from './api/investments.js';
import { allocationTargetSchema, diversificationInsights, shownInsights } from './insights.js';

const holding = (ticker: string, type: SecurityType, valueMinor: number): Holding => ({
  security: { id: ticker, ticker, name: ticker, type, currency: 'USD' },
  quantity: '1',
  price: null,
  priceAsOf: null,
  priceSource: null,
  valueMinor,
  costBasisMinor: null,
  gainMinor: null,
  positions: [],
  classification: { classes: { other: 1 }, source: 'unknown', sector: null },
});
const overview = (holdings: Holding[]): InvestmentsOverview => ({
  currency: 'USD',
  totalMinor: 0,
  target: null,
  realEstate: [],
  accounts: [],
  holdings,
});

describe('diversification insights (#148, I8)', () => {
  it('describes a single stock past 10%, never a fund', () => {
    const i = diversificationInsights(
      overview([
        holding('NWND', 'stock', 31_000),
        holding('VTI', 'etf', 60_000),
        holding('SMALL', 'stock', 9_000),
      ]),
    );
    expect(i.map((x) => x.text)).toEqual(['NWND is 31% of what you hold.']);
    expect(i[0]!.text).not.toMatch(/sell|buy|should/i);
  });

  it('says how much the top 5 are, past 60%, and how much is cash, past 10%', () => {
    const i = diversificationInsights(
      overview([
        ...['A', 'B', 'C', 'D', 'E'].map((t) => holding(t, 'etf', 15_000)),
        holding('F', 'etf', 5_000),
        holding('CASH', 'cash', 20_000),
      ]),
    );
    expect(i.map((x) => x.kind)).toEqual(['concentration', 'cash']);
    expect(i[1]!.text).toBe('Cash is 20% of what’s in your investment accounts.');
  });

  it('stays dismissed until it changes by 5 points', () => {
    const at31 = diversificationInsights(
      overview([holding('NWND', 'stock', 31), holding('VTI', 'etf', 69)]),
    );
    const dismissed = { [at31[0]!.id]: at31[0]!.signature };
    expect(shownInsights(at31, dismissed)).toEqual([]);
    const at34 = diversificationInsights(
      overview([holding('NWND', 'stock', 34), holding('VTI', 'etf', 66)]),
    );
    expect(shownInsights(at34, dismissed)).toEqual([]);
    const at36 = diversificationInsights(
      overview([holding('NWND', 'stock', 36), holding('VTI', 'etf', 64)]),
    );
    expect(shownInsights(at36, dismissed)).toHaveLength(1);
  });

  it('takes a target mix that adds up to 100%', () => {
    expect(allocationTargetSchema.safeParse({ target: { us_stocks: 60, bonds: 40 } }).success).toBe(
      true,
    );
    expect(allocationTargetSchema.safeParse({ target: { us_stocks: 60, bonds: 30 } }).success).toBe(
      false,
    );
    expect(allocationTargetSchema.safeParse({ target: { gold: 100 } }).success).toBe(false);
    expect(allocationTargetSchema.safeParse({ target: null }).success).toBe(true);
  });
});
