// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlowBreakdown } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { moneyFlow, placeFlow } from './money-flow.js';
import { squarify, squarifyGroups } from './squarify.js';

type Row = CashFlowBreakdown['rows'][number];
const row = (id: string, group: string | null, spendingMinor: number, incomeMinor = 0): Row => ({
  categoryId: id,
  name: id,
  group,
  incomeMinor,
  spendingMinor,
  transactions: 1,
});
const sum = (xs: { minor: number }[]) => xs.reduce((s, x) => s + x.minor, 0);

describe('money flow', () => {
  it('balances, with what’s left over', () => {
    const f = moneyFlow(
      [row('pay', 'Income', 0, 5_000), row('rent', 'Home', 2_000), row('power', 'Home', 100)],
      0,
    );
    expect(f.from.map((x) => [x.name, x.minor])).toEqual([['pay', 5_000]]);
    expect(f.to.map((x) => [x.name, x.minor])).toEqual([
      ['Home', 2_100],
      ['Left over', 2_900],
    ]);
    expect(f.to[0]!.categories).toBe('rent,power');
  });

  it('balances from savings when more went out, whoever’s money it is', () => {
    const rows = [row('pay', 'Income', 0, 1_000), row('rent', 'Home', 2_000)];
    for (const contributions of [0, 700, -300]) {
      const f = moneyFlow(rows, contributions);
      expect(sum(f.from)).toBe(sum(f.to));
      expect(f.totalMinor).toBe(sum(f.to));
    }
    expect(moneyFlow(rows, 0).from.at(-1)).toMatchObject({ name: 'From savings', minor: 1_000 });
    expect(moneyFlow(rows, 700).from.map((x) => x.name)).toEqual([
      'pay',
      'Contributions',
      'From savings',
    ]);
    expect(moneyFlow(rows, -300).to.map((x) => x.name)).toEqual(['Home', 'To Ours']);
  });

  it('puts what came back on the side it came from', () => {
    const f = moneyFlow(
      [row('shoes', 'Shopping', -500), row('pay', 'Income', 0, -200), row('food', 'Food', 100)],
      0,
    );
    expect(f.from.map((x) => [x.name, x.minor])).toEqual([['Back from Shopping', 500]]);
    expect(f.to.map((x) => [x.name, x.minor])).toEqual([
      ['Food', 100],
      ['pay, taken back', 200],
      ['Left over', 200],
    ]);
  });

  it('gathers slivers, keeping the sum and what they open', () => {
    const f = moneyFlow(
      [
        row('pay', 'Income', 0, 100_000),
        row('a', 'A', 60_000),
        row('b', 'B', 300),
        row('c', 'C', 200),
      ],
      0,
    );
    expect(f.to.map((x) => [x.name, x.minor])).toEqual([
      ['A', 60_000],
      ['Smaller groups', 500],
      ['Left over', 39_500],
    ]);
    expect(f.to[1]!.categories).toBe('b,c');
  });

  it('places every end inside the drawing, apart, and meeting the middle exactly', () => {
    const f = moneyFlow(
      [
        row('pay', 'Income', 0, 9_000),
        ...Array.from({ length: 8 }, (_, i) => row(`c${i}`, `G${i}`, 1_000 + i)),
      ],
      0,
    );
    const { from, to, bar } = placeFlow(f, 480);
    for (const side of [from, to]) {
      expect(side[0]!.y).toBeGreaterThanOrEqual(0);
      expect(side.at(-1)!.y + side.at(-1)!.height).toBeLessThanOrEqual(480);
      expect(side.reduce((s, e) => s + e.height, 0)).toBeCloseTo(bar.height);
      side.slice(1).forEach((e, i) => {
        expect(e.y).toBeGreaterThan(side[i]!.y + side[i]!.height);
        expect(e.middle).toBeCloseTo(side[i]!.middle + side[i]!.height);
      });
    }
  });
});

describe('treemap layout', () => {
  it('fills the space exactly, sized by value, without overlaps', () => {
    const values = [2_150, 612, 291, 164, 142, 131, 118, 95, 86, 60, 23];
    const into = { x: 0, y: 0, width: 900, height: 400 };
    const boxes = squarify(values, into);
    expect(boxes).toHaveLength(values.length);
    const total = values.reduce((a, b) => a + b, 0);
    boxes.forEach((b, i) => {
      expect(b.width * b.height).toBeCloseTo((values[i]! / total) * 360_000, 3);
      expect(b.x + b.width).toBeLessThanOrEqual(900.001);
      expect(b.y + b.height).toBeLessThanOrEqual(400.001);
      for (const o of boxes.slice(i + 1)) {
        const wide = Math.min(b.x + b.width, o.x + o.width) - Math.max(b.x, o.x);
        const tall = Math.min(b.y + b.height, o.y + o.height) - Math.max(b.y, o.y);
        expect(Math.min(wide, tall)).toBeLessThan(0.001);
      }
    });
    // Groups stay together: each one's tiles exactly cover a box of its own.
    const items: { minor: number; group?: string }[] = values.map((minor, i) => ({
      minor,
      group: `g${i % 3}`,
    }));
    const laid = squarifyGroups([...items, { minor: 0 }, { minor: -5 }], into);
    expect(laid).toHaveLength(items.length);
    for (const g of ['g0', 'g1', 'g2']) {
      const of = laid.filter((l) => l.item.group === g).map((l) => l.box);
      const x = Math.min(...of.map((b) => b.x));
      const y = Math.min(...of.map((b) => b.y));
      const right = Math.max(...of.map((b) => b.x + b.width));
      const bottom = Math.max(...of.map((b) => b.y + b.height));
      expect(of.reduce((s, b) => s + b.width * b.height, 0)).toBeCloseTo(
        (right - x) * (bottom - y),
        3,
      );
    }
    expect(squarify([], into)).toEqual([]);
    expect(squarify([5], into)).toEqual([into]);
  });
});
