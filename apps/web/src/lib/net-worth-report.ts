// SPDX-License-Identifier: AGPL-3.0-or-later
import type { NetWorthReport } from '@fiscus/shared';
import { GROUPS } from './accounts.js';
import { niceTicks } from './balance-chart.js';

// The net worth report's sums (reports walkthrough §4), from each account's balance at the end of
// every period: pure, so they're tested without a browser.

type Account = NetWorthReport['accounts'][number];

/** The balance before a period begins: the period before's end, or the range's opening. */
const opening = (a: Account, i: number) => (i === 0 ? a.beforeMinor : a.valuesMinor[i - 1]!);

export interface Position {
  id: string;
  name: string;
  /** Worth at the end of the period; null when it isn't there then. */
  valueMinor: number | null;
  /** Over the period, and from the range's start to its end. */
  changeMinor: number;
  rangeChangeMinor: number;
  addedOn: string | null;
  children: Position[];
}

function positionOf(a: Account, i: number): Position {
  return {
    id: a.id,
    name: a.name,
    valueMinor: a.valuesMinor[i] ?? null,
    changeMinor: (a.valuesMinor[i] ?? 0) - (opening(a, i) ?? 0),
    rangeChangeMinor: (a.valuesMinor.at(-1) ?? 0) - (a.beforeMinor ?? 0),
    addedOn: a.addedOn,
    children: [],
  };
}

export function sumOf(id: string, name: string, accounts: Account[], i: number): Position {
  const children = accounts.map((a) => positionOf(a, i));
  const add = (pick: (p: Position) => number) => children.reduce((s, c) => s + pick(c), 0);
  return {
    id,
    name,
    valueMinor: children.some((c) => c.valueMinor !== null) ? add((c) => c.valueMinor ?? 0) : null,
    changeMinor: add((c) => c.changeMinor),
    rangeChangeMinor: add((c) => c.rangeChangeMinor),
    addedOn: null,
    children: children.sort((a, b) => Math.abs(b.valueMinor ?? 0) - Math.abs(a.valueMinor ?? 0)),
  };
}

/** By kind of account, in the order Accounts lists them. */
export const byType = (accounts: Account[], i: number): Position[] =>
  GROUPS.map((g) => ({ g, of: accounts.filter((a) => g.types.includes(a.type)) }))
    .filter(({ of }) => of.length > 0)
    .map(({ g, of }) => sumOf(g.id, g.label, of, i));

/** Each person's own, then what's shared: every account once (R9). */
export function byOwner(
  accounts: Account[],
  i: number,
  members: { id: string; displayName: string; isYou: boolean }[],
): Position[] {
  const ordered = [...members].sort((a, b) => Number(b.isYou) - Number(a.isYou));
  const known = new Set(['shared', ...members.map((m) => m.id)]);
  return [
    ...ordered.map((m) => ({
      id: m.id,
      name: m.isYou ? 'Yours alone' : `${m.displayName}’s alone`,
      of: accounts.filter((a) => a.owner === m.id),
    })),
    { id: 'shared', name: 'Ours', of: accounts.filter((a) => a.owner === 'shared') },
    {
      id: 'none',
      name: 'No one’s now',
      of: accounts.filter((a) => a.owner === null || !known.has(a.owner)),
    },
  ]
    .filter(({ of }) => of.length > 0)
    .map(({ id, name, of }) => sumOf(id, name, of, i));
}

/** Your part of what's shared, at the end of a period: what Mine adds to what's yours alone. */
export const yourPartOfOurs = (accounts: Account[], i: number) =>
  accounts
    .filter((a) => a.owner === 'shared')
    .reduce((s, a) => s + Math.round(((a.valuesMinor[i] ?? 0) * a.yourShareBps) / 10_000), 0);

/** Net worth at the end of each period; null before there was anything to count. */
export const totalsOf = (report: NetWorthReport): (number | null)[] =>
  report.periods.map((_, i) =>
    report.accounts.some((a) => a.valuesMinor[i] !== null)
      ? report.accounts.reduce((s, a) => s + (a.valuesMinor[i] ?? 0), 0)
      : null,
  );

/** Round gridlines around the values, not from zero: a line shows change. */
export function worthScale(values: number[]) {
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const lo = ticks[0]!;
  const hi = ticks.at(-1)!;
  return { ticks, y: (minor: number) => 100 - ((minor - lo) / (hi - lo)) * 100 };
}
