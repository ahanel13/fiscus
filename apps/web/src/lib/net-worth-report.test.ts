// SPDX-License-Identifier: AGPL-3.0-or-later
import type { NetWorthReport } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { byOwner, byType, totalsOf, worthScale, yourPartOfOurs } from './net-worth-report.js';

type Account = NetWorthReport['accounts'][number];
const account = (o: Partial<Account>): Account => ({
  id: 'a',
  name: 'A',
  type: 'depository',
  owner: 'me',
  yourShareBps: 10_000,
  addedOn: null,
  beforeMinor: 0,
  valuesMinor: [],
  ...o,
});
const accounts = [
  account({ id: 'mine', beforeMinor: 1_000, valuesMinor: [1_200, 1_500] }),
  account({
    id: 'joint',
    owner: 'shared',
    yourShareBps: 5_000,
    beforeMinor: 4_000,
    valuesMinor: [4_000, 3_001],
  }),
  account({
    id: 'card',
    type: 'credit',
    owner: 'shared',
    yourShareBps: 5_000,
    beforeMinor: null,
    valuesMinor: [null, -500],
    addedOn: '2026-12-02',
  }),
  account({
    id: 'sams',
    owner: 'sam',
    yourShareBps: 0,
    beforeMinor: 700,
    valuesMinor: [700, null],
  }),
];
const members = [
  { id: 'sam', displayName: 'Sam', isYou: false },
  { id: 'me', displayName: 'Alex', isYou: true },
];

describe('net worth report', () => {
  it('adds up the same by type and by owner, each account once', () => {
    const report = { periods: [{}, {}], accounts } as unknown as NetWorthReport;
    expect(totalsOf(report)).toEqual([5_900, 4_001]);
    for (const i of [0, 1]) {
      for (const lines of [byType(accounts, i), byOwner(accounts, i, members)]) {
        expect(lines.reduce((s, l) => s + (l.valueMinor ?? 0), 0)).toBe(totalsOf(report)[i]);
      }
    }
  });

  it('says how much a period and the range changed, counting what came and went', () => {
    const owners = byOwner(accounts, 1, members);
    expect(owners.map((o) => [o.name, o.valueMinor, o.changeMinor, o.rangeChangeMinor])).toEqual([
      ['Yours alone', 1_500, 300, 500],
      ['Sam’s alone', null, -700, -700],
      ['Ours', 2_501, -1_499, -1_499],
    ]);
    expect(byType(accounts, 1).map((t) => t.name)).toEqual(['Cash', 'Credit cards']);
    // Half of 3,001 and of −500.
    expect(yourPartOfOurs(accounts, 1)).toBe(1_501 - 250);
  });

  it('draws around the values, not from zero', () => {
    const { ticks, y } = worthScale([1_000_000, 1_040_000]);
    expect(ticks[0]).toBeGreaterThan(0);
    expect(y(1_040_000)).toBeLessThan(y(1_000_000));
  });
});
