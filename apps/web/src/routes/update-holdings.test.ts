// SPDX-License-Identifier: AGPL-3.0-or-later
import type { InvestmentsOverview } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { changesOf, positionsOf } from './update-holdings.js';

const security = (id: string, ticker: string | null, type = 'etf') => ({
  id,
  ticker,
  name: ticker ?? 'Target 2055 Trust',
  type: type as never,
  currency: 'USD',
});
const holding = (s: ReturnType<typeof security>, quantity: string, valueMinor: number) => ({
  security: s,
  quantity,
  price: null,
  priceAsOf: null,
  priceSource: null,
  valueMinor,
  costBasisMinor: null,
  gainMinor: null,
  classification: { classes: { other: 1 }, source: 'unknown' as const, sector: null },
  positions: [
    {
      accountId: 'a',
      accountName: 'A',
      quantity,
      costBasisMinor: null,
      valueMinor,
      source: 'manual' as const,
    },
  ],
});
const data: InvestmentsOverview = {
  currency: 'USD',
  totalMinor: 0,
  target: null,
  realEstate: [],
  accounts: [],
  holdings: [
    holding(security('vti', 'VTI'), '10', 300_000),
    holding(security('trust', null, 'other'), '5', 30_000),
    holding(security('cash', null, 'cash'), '12.5', 1_250),
  ],
};

describe('update holdings (#142)', () => {
  it('lists an account’s positions, its cash apart', () => {
    const { rows, cashMinor } = positionsOf(data, 'a');
    expect(rows.map((r) => [r.securityId, r.quantity])).toEqual([
      ['vti', '10'],
      ['trust', '5'],
    ]);
    expect(cashMinor).toBe(1_250);
    expect(positionsOf(data, 'b')).toEqual({ rows: [], cashMinor: 0 });
  });

  it('sends only what changed; a unit price only for a fund without a ticker', () => {
    const { rows, cashMinor } = positionsOf(data, 'a');
    expect(changesOf(rows, cashMinor, cashMinor)).toBeNull();
    rows[0]!.quantity = '12';
    rows[0]!.price = '300';
    rows[1]!.price = '61.2';
    rows.push({
      key: 'f',
      priceLabel: null,
      securityId: null,
      ticker: 'fxaix',
      name: '',
      current: '',
      quantity: '3',
      price: '',
    });
    rows.push({
      key: 'n',
      priceLabel: null,
      securityId: null,
      ticker: '',
      name: '',
      current: '',
      quantity: '',
      price: '',
    });
    expect(changesOf(rows, 5_000, cashMinor)).toEqual({
      positions: [
        { securityId: 'vti', quantity: '12' },
        { securityId: 'trust', quantity: '5', price: '61.2' },
        { security: { ticker: 'FXAIX', name: 'FXAIX' }, quantity: '3' },
      ],
      cashMinor: 5_000,
    });
  });
});
