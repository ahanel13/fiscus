// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { allocate } from './allocation.js';
import type { Holding, InvestmentsOverview } from './api/investments.js';
import { type AssetClass, classify } from './asset-classes.js';

const holding = (
  ticker: string,
  type: Holding['security']['type'],
  positions: { accountId: string; valueMinor: number | null }[],
  over: { assetClass?: AssetClass } = {},
): Holding => ({
  security: { id: ticker, ticker, name: ticker, type, currency: 'USD' },
  quantity: '1',
  price: '1',
  priceAsOf: null,
  priceSource: null,
  valueMinor: positions.reduce((s, p) => s + (p.valueMinor ?? 0), 0),
  costBasisMinor: null,
  gainMinor: null,
  positions: positions.map((p) => ({
    ...p,
    accountName: p.accountId,
    quantity: '1',
    costBasisMinor: null,
    source: 'manual',
  })),
  classification: classify({ ticker, type, assetClass: over.assetClass ?? null, sector: null }),
});

const overview: InvestmentsOverview = {
  currency: 'USD',
  totalMinor: 0,
  target: null,
  realEstate: [],
  accounts: [
    {
      id: 'ira',
      name: 'IRA',
      balanceMinor: 60_000,
      detail: true,
      manual: true,
      yours: true,
      ownerIds: ['me'],
      taxTreatment: 'roth',
      taxTreatmentGuessed: false,
    },
    {
      id: 'joint',
      name: 'Joint',
      balanceMinor: 40_000,
      detail: true,
      manual: true,
      yours: true,
      ownerIds: ['me', 'sam'],
      taxTreatment: 'taxable',
      taxTreatmentGuessed: true,
    },
    {
      id: 'sams',
      name: 'Sam’s crypto',
      balanceMinor: 10_000,
      detail: false,
      manual: false,
      yours: false,
      ownerIds: ['sam'],
      taxTreatment: 'traditional',
      taxTreatmentGuessed: true,
    },
  ],
  holdings: [
    holding('VT', 'etf', [{ accountId: 'ira', valueMinor: 50_000 }]),
    holding('AGG', 'etf', [{ accountId: 'joint', valueMinor: 30_000 }]),
    holding('NWND', 'stock', [{ accountId: 'joint', valueMinor: 10_000 }]),
    holding('ZZZZ', 'mutual_fund', [{ accountId: 'ira', valueMinor: 10_000 }]),
    holding('NOPR', 'stock', [{ accountId: 'ira', valueMinor: null }]),
  ],
};
const names = new Map([['sam', 'Sam']]);
const byKey = (a: ReturnType<typeof allocate>) =>
  Object.fromEntries(a.slices.map((s) => [s.key, s.valueMinor]));

describe('allocate (#145, I6, I9)', () => {
  it('splits a fund by what’s in it, and counts an unknown fund as Other', () => {
    const a = allocate(overview, 'class', names, 'me');
    expect(byKey(a)).toEqual({
      us_stocks: 31_000 + 10_000,
      intl_stocks: 19_000,
      bonds: 30_000,
      other: 10_000,
      unknown: 10_000,
    });
    expect(a.unclassified).toEqual(['ZZZZ']);
    expect(a.notBrokenDown).toEqual(['Sam’s crypto']);
    expect(a.unpriced).toBe(1);
    expect(a.slices[0]!.label).toBe('US stocks');
    expect(a.slices.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 10);
  });

  it('uses the household’s own class over Fiscus’s', () => {
    const own = {
      ...overview,
      holdings: [
        holding('AGG', 'etf', [{ accountId: 'ira', valueMinor: 100 }], { assetClass: 'other' }),
      ],
    };
    expect(byKey(allocate(own, 'class', names, 'me'))).toMatchObject({ other: 100 });
  });

  it('groups by sector, with what has none as Not set', () => {
    const a = allocate(overview, 'sector', names, 'me');
    expect(a.slices.find((s) => s.key === 'not_set')?.valueMinor).toBe(20_000);
    expect(a.slices.find((s) => s.key === 'sector:Diversified')?.valueMinor).toBe(80_000);
  });

  it('groups by account and by owner, from balances', () => {
    expect(byKey(allocate(overview, 'account', names, 'me'))).toEqual({
      ira: 60_000,
      joint: 40_000,
      sams: 10_000,
    });
    const owners = allocate(overview, 'owner', names, 'me');
    expect(owners.slices.map((s) => [s.label, s.valueMinor])).toEqual([
      ['Yours', 60_000],
      ['Ours', 40_000],
      ['Sam’s', 10_000],
    ]);
  });

  it('groups by tax treatment, from balances (#169)', () => {
    expect(byKey(allocate(overview, 'tax', names, 'me'))).toEqual({
      tax_free: 60_000,
      taxable: 40_000,
      tax_deferred: 10_000,
    });
  });

  it('counts homes as real estate, unless left out; never by tax treatment (#146)', () => {
    const withHome = {
      ...overview,
      realEstate: [{ id: 'house', name: 'House', balanceMinor: 400_000, ownerIds: ['me', 'sam'] }],
    };
    expect(byKey(allocate(withHome, 'class', names, 'me')).real_estate).toBe(400_000);
    expect(byKey(allocate(withHome, 'account', names, 'me')).house).toBe(400_000);
    expect(byKey(allocate(withHome, 'owner', names, 'me')).ours).toBe(40_000 + 400_000);
    expect(
      byKey(allocate(withHome, 'class', names, 'me', { realEstate: false })).real_estate,
    ).toBeUndefined();
    expect(Object.keys(byKey(allocate(withHome, 'tax', names, 'me')))).not.toContain('real_estate');
  });
});
