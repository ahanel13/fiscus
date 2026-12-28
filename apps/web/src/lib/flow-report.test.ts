// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FlowReport } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { at, COLORED, colorOf, linesOf, reportScale, stackOf } from './flow-report.js';

type Row = FlowReport['rows'][number];
const row = (key: string | null, o: Partial<Row> = {}): Row => ({
  key,
  name: key,
  group: null,
  amountMinor: 0,
  beforeMinor: null,
  averageMinor: null,
  transactions: 1,
  periods: [],
  ...o,
});

describe('flow reports', () => {
  it('puts categories under their groups, with the group’s own sums', () => {
    const lines = linesOf(
      [
        row('rent', {
          group: 'Home',
          amountMinor: 900,
          averageMinor: 450,
          beforeMinor: 800,
          periods: [
            [0, 400],
            [1, 500],
          ],
        }),
        row('none', { name: 'Uncategorized', amountMinor: 500, periods: [[1, 500]] }),
        row('power', {
          group: 'Home',
          amountMinor: 100,
          averageMinor: 50,
          beforeMinor: 0,
          periods: [[1, 100]],
        }),
        row('food', { group: 'Food', amountMinor: 1_200, periods: [[0, 1_200]] }),
      ],
      'category',
    );
    expect(lines.map((l) => [l.name, l.amountMinor])).toEqual([
      ['Food', 1_200],
      ['Home', 1_000],
      ['Uncategorized', 500],
    ]);
    const home = lines[1]!;
    expect(home.children.map((c) => c.name)).toEqual(['rent', 'power']);
    expect([at(home, 0), at(home, 1), at(home, 2)]).toEqual([400, 600, 0]);
    expect([home.averageMinor, home.beforeMinor]).toEqual([500, 800]);
    // A group opens all its categories.
    expect(home.open).toEqual({ category: 'rent,power' });
  });

  it('opens each kind of row by the filter that matches it', () => {
    expect(linesOf([row('A & B, Inc')], 'merchant')[0]!.open).toEqual({ merchant: 'A & B, Inc' });
    expect(linesOf([row(null, { name: null })], 'tag')[0]).toMatchObject({
      name: 'Untagged',
      open: { untagged: 'true' },
    });
    const people = linesOf(
      [row('shared', { name: null }), row('m1'), row('gone', { name: null })],
      'person',
      (id) => (id === 'm1' ? 'Yours' : null),
    );
    expect(people.map((p) => [p.name, p.open])).toEqual([
      ['Ours', { lens: 'shared' }],
      ['Yours', { lens: 'member:m1' }],
      ['Someone who’s left', null],
    ]);
  });

  it('stacks the largest, the rest as one, and refunds below zero', () => {
    const lines = linesOf(
      Array.from({ length: 10 }, (_, i) =>
        row(`m${i}`, { amountMinor: 100 - i, periods: [[0, i === 1 ? -30 : 10]] }),
      ),
      'merchant',
    );
    const stack = stackOf(lines, 0);
    expect(stack).toHaveLength(COLORED + 1);
    expect(stack.at(-1)).toEqual({ color: colorOf(COLORED), from: 60, to: 90 });
    expect(stack[1]).toEqual({ color: colorOf(1), from: 0, to: -30 });
    expect(stackOf(lines, 5)).toEqual([]);
    const { ticks, y } = reportScale([stack]);
    expect(ticks[0]).toBeLessThanOrEqual(-30);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(90);
    expect(y(90)).toBeLessThan(y(0));
  });
});
