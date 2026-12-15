// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { type LotTransaction, replayLots } from './lots.js';

const t = (
  over: Partial<LotTransaction> & Pick<LotTransaction, 'id' | 'type'>,
): LotTransaction => ({
  date: '2026-01-01',
  quantity: null,
  price: null,
  amountMinor: 0,
  feesMinor: 0,
  ...over,
});

describe('replayLots (#142, I4, I5)', () => {
  it('sells first in, first out, and keeps the cost of what’s left', () => {
    const r = replayLots([
      t({
        id: 'a',
        type: 'buy',
        date: '2026-01-02',
        quantity: 10,
        price: 100,
        amountMinor: -100_000,
      }),
      t({
        id: 'b',
        type: 'buy',
        date: '2026-02-02',
        quantity: 10,
        price: 120,
        amountMinor: -120_000,
      }),
      t({
        id: 'c',
        type: 'sell',
        date: '2026-03-02',
        quantity: -15,
        price: 130,
        amountMinor: 195_000,
      }),
    ]);
    expect(r.quantity).toBe(5);
    // Half of the second lot is left: $600.
    expect(r.costBasisMinor).toBe(60_000);
    expect(r.lots.map((l) => l.remaining)).toEqual([0, 5]);
    expect(r).toMatchObject({ price: 130, priceAsOf: '2026-03-02', oversold: 0 });
  });

  it('works a cost out from quantity, price and fees when the amount isn’t given', () => {
    const r = replayLots([t({ id: 'a', type: 'buy', quantity: 3, price: 10.5, feesMinor: 100 })]);
    expect(r.costBasisMinor).toBe(3250);
  });

  it('splits multiply what’s held and keep the cost', () => {
    const r = replayLots([
      t({ id: 'a', type: 'buy', quantity: 10, price: 50, amountMinor: -50_000 }),
      t({ id: 's', type: 'split', date: '2026-06-01', quantity: 2 }),
    ]);
    expect(r).toMatchObject({ quantity: 20, costBasisMinor: 50_000, price: 25 });
  });

  it('leaves the basis unknown when a transfer in had no price, never guessed', () => {
    const r = replayLots([
      t({ id: 'a', type: 'buy', quantity: 1, price: 10, amountMinor: -1000 }),
      t({ id: 'b', type: 'transfer_in', quantity: 4 }),
    ]);
    expect(r).toMatchObject({ quantity: 5, costBasisMinor: null });
  });

  it('says when more was sold than held', () => {
    const r = replayLots([
      t({ id: 'a', type: 'buy', quantity: 1, price: 10, amountMinor: -1000 }),
      t({ id: 'b', type: 'sell', quantity: -3, price: 10, amountMinor: 3000 }),
    ]);
    expect(r).toMatchObject({ quantity: 0, oversold: 2, costBasisMinor: 0 });
  });

  it('adds income paid into cash, and takes a fee out of it (#142)', () => {
    const r = replayLots(
      [
        {
          id: 'd',
          date: '2026-01-02',
          type: 'transfer_in',
          quantity: 100,
          price: 1,
          amountMinor: 10_000,
          feesMinor: 0,
        },
        {
          id: 'i',
          date: '2026-01-03',
          type: 'interest',
          quantity: 0.5,
          price: 1,
          amountMinor: 50,
          feesMinor: 0,
        },
        {
          id: 'f',
          date: '2026-01-04',
          type: 'fee',
          quantity: -3,
          price: 1,
          amountMinor: -300,
          feesMinor: 0,
        },
      ],
      100,
    );
    expect(r.quantity).toBe(97.5);
    expect(r.costBasisMinor).toBe(9_750);
  });

  it('realizes a sell’s gain against what its shares cost, first in, first out (#144)', () => {
    const r = replayLots(
      [
        {
          id: 'b1',
          date: '2026-01-02',
          type: 'buy',
          quantity: 10,
          price: 100,
          amountMinor: -100_000,
          feesMinor: 0,
        },
        {
          id: 'b2',
          date: '2026-02-02',
          type: 'buy',
          quantity: 10,
          price: 120,
          amountMinor: -120_000,
          feesMinor: 0,
        },
        {
          id: 's1',
          date: '2026-03-02',
          type: 'sell',
          quantity: -15,
          price: 130,
          amountMinor: 194_000,
          feesMinor: 1_000,
        },
        {
          id: 't1',
          date: '2026-03-05',
          type: 'transfer_in',
          quantity: 5,
          price: null,
          amountMinor: 0,
          feesMinor: 0,
        },
        {
          id: 's2',
          date: '2026-04-02',
          type: 'sell',
          quantity: -10,
          price: 140,
          amountMinor: 140_000,
          feesMinor: 0,
        },
      ],
      100,
    );
    // 194,000 brought, less 10 at 100 and 5 at 120.
    expect(r.realized).toEqual([
      { transactionId: 's1', date: '2026-03-02', gainMinor: 194_000 - 100_000 - 60_000 },
      // Half from b2's known cost, half from a transfer with none: not known.
      { transactionId: 's2', date: '2026-04-02', gainMinor: null },
    ]);
  });
});
