// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FlowReport, FlowReportBy } from '@fiscus/shared';
import { niceTicks } from './balance-chart.js';

// What the Spending and Income reports show, worked out from the api's rows: pure, so it's tested
// without a browser.

type Row = FlowReport['rows'][number];

/** One line of the breakdown: a category's group with its categories, or a row on its own. */
export interface Line {
  id: string;
  name: string;
  /** Its transactions, as Transactions' filters; null when it can't be opened. */
  open: Record<string, string> | null;
  amountMinor: number;
  beforeMinor: number | null;
  averageMinor: number | null;
  /** Per bucket; missing is zero. */
  periods: ReadonlyMap<number, number>;
  children: Line[];
}

export const at = (line: Line, period: number) => line.periods.get(period) ?? 0;

const FALLBACK: Record<FlowReportBy, string> = {
  category: 'Uncategorized',
  merchant: 'No name',
  tag: 'Untagged',
  person: 'Someone who’s left',
};

function lineOf(r: Row, by: FlowReportBy, personName: (id: string) => string | null): Line {
  const name =
    by === 'person'
      ? r.key === 'shared'
        ? 'Ours'
        : ((r.key && personName(r.key)) ?? r.name ?? FALLBACK.person)
      : (r.name ?? FALLBACK[by]);
  const open: Record<string, string> | null =
    by === 'category'
      ? { category: r.key! }
      : by === 'merchant'
        ? { merchant: r.key! }
        : by === 'tag'
          ? r.key
            ? { tag: r.key }
            : { untagged: 'true' }
          : r.key === 'shared'
            ? { lens: 'shared' }
            : r.key && personName(r.key)
              ? { lens: `member:${r.key}` }
              : null;
  return {
    id: `${by}:${r.key ?? ''}`,
    name,
    open,
    amountMinor: r.amountMinor,
    beforeMinor: r.beforeMinor,
    averageMinor: r.averageMinor,
    periods: new Map(r.periods),
    children: [],
  };
}

/** The breakdown's lines: categories under their groups, most first; everything else as it is. */
export function linesOf(
  rows: Row[],
  by: FlowReportBy,
  personName: (id: string) => string | null = () => null,
): Line[] {
  const lines = rows.map((r) => ({ group: r.group, line: lineOf(r, by, personName) }));
  if (by !== 'category') return lines.map((l) => l.line);
  const groups = new Map<string, Line[]>();
  const out: Line[] = [];
  for (const { group, line } of lines) {
    if (group === null) out.push(line);
    else groups.set(group, [...(groups.get(group) ?? []), line]);
  }
  const sum = (xs: Line[], pick: (l: Line) => number | null) =>
    xs.some((x) => pick(x) !== null) ? xs.reduce((s, x) => s + (pick(x) ?? 0), 0) : null;
  for (const [name, children] of groups) {
    const periods = new Map<number, number>();
    for (const c of children) {
      for (const [i, v] of c.periods) periods.set(i, (periods.get(i) ?? 0) + v);
    }
    out.push({
      id: `group:${name}`,
      name,
      open: { category: children.map((c) => c.open!.category).join(',') },
      amountMinor: children.reduce((s, c) => s + c.amountMinor, 0),
      beforeMinor: sum(children, (c) => c.beforeMinor),
      averageMinor: sum(children, (c) => c.averageMinor),
      periods,
      children,
    });
  }
  return out.sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name));
}

/** The largest get a color each; the rest share the last. */
export const COLORED = 7;
export const colorOf = (rank: number) => `var(--chart-${rank < COLORED ? rank + 1 : 8})`;

export interface Segment {
  color: string;
  /** From and to, in minor units: refunds go below zero. */
  from: number;
  to: number;
}

/** A period's bar, largest at the bottom, the rest as one. What came back is below zero. */
export function stackOf(lines: Line[], period: number): Segment[] {
  const parts = lines.slice(0, COLORED).map((l, i) => ({ color: colorOf(i), v: at(l, period) }));
  const rest = lines.slice(COLORED).reduce((s, l) => s + at(l, period), 0);
  parts.push({ color: colorOf(COLORED), v: rest });
  let up = 0;
  let down = 0;
  return parts
    .filter((p) => p.v !== 0)
    .map(({ color, v }) => {
      const from = v > 0 ? up : down;
      if (v > 0) up += v;
      else down += v;
      return { color, from, to: from + v };
    });
}

/** Round gridlines covering every bar, always with zero; `y` is 0–100 from the top. */
export function reportScale(stacks: Segment[][]) {
  const ends = stacks.flat().map((s) => s.to);
  const max = Math.max(0, ...ends);
  const min = Math.min(0, ...ends);
  const ticks = max === min ? [0, 100] : niceTicks(min, max);
  const lo = ticks[0]!;
  const hi = ticks.at(-1)!;
  return { ticks, y: (minor: number) => 100 - ((minor - lo) / (hi - lo)) * 100 };
}
