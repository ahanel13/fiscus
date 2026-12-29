// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlowBreakdown } from '@fiscus/shared';

// Where a period's money came from and went (#159, reports walkthrough R5): the two sides always
// come to the same, with what's left over or what savings made up. Pure, so it's tested.

export interface FlowEnd {
  id: string;
  name: string;
  minor: number;
  kind: 'income' | 'contribution' | 'spending' | 'balance' | 'back';
  /** The categories in it, as Transactions' filter; null when it isn't transactions to open. */
  categories: string | null;
}

export interface MoneyFlow {
  from: FlowEnd[];
  to: FlowEnd[];
  totalMinor: number;
}

/** Below this part of the whole, spending is gathered: a sliver can't be read or pointed at. */
const SMALL = 0.01;

export function moneyFlow(
  rows: CashFlowBreakdown['rows'],
  /** In for Ours, out (negative) for one person, 0 for All. */
  contributionsMinor: number,
): MoneyFlow {
  const from: FlowEnd[] = [];
  const to: FlowEnd[] = [];
  const groups = new Map<string, { minor: number; ids: string[] }>();
  for (const r of rows) {
    if (r.incomeMinor > 0) {
      from.push({
        id: `in:${r.categoryId}`,
        name: r.name,
        minor: r.incomeMinor,
        kind: 'income',
        categories: r.categoryId,
      });
    } else if (r.incomeMinor < 0) {
      // More taken back than paid, like a corrected paycheck: money that went.
      to.push({
        id: `in:${r.categoryId}`,
        name: `${r.name}, taken back`,
        minor: -r.incomeMinor,
        kind: 'back',
        categories: r.categoryId,
      });
    }
    if (r.spendingMinor !== 0) {
      const name = r.group ?? r.name;
      const g = groups.get(name) ?? { minor: 0, ids: [] };
      g.minor += r.spendingMinor;
      if (r.categoryId) g.ids.push(r.categoryId);
      groups.set(name, g);
    }
  }
  if (contributionsMinor > 0) {
    from.push({
      id: 'contributions',
      name: 'Contributions',
      minor: contributionsMinor,
      kind: 'contribution',
      categories: null,
    });
  }
  const spending: FlowEnd[] = [];
  for (const [name, g] of groups) {
    const categories = g.ids.join(',') || null;
    if (g.minor > 0) {
      spending.push({ id: `out:${name}`, name, minor: g.minor, kind: 'spending', categories });
    } else if (g.minor < 0) {
      // More came back than was spent.
      from.push({
        id: `out:${name}`,
        name: `Back from ${name}`,
        minor: -g.minor,
        kind: 'back',
        categories,
      });
    }
  }
  const sum = (xs: FlowEnd[]) => xs.reduce((s, x) => s + x.minor, 0);
  const most = (a: FlowEnd, b: FlowEnd) => b.minor - a.minor || a.name.localeCompare(b.name);
  from.sort(most);
  spending.sort(most);
  const whole = Math.max(sum(from), sum(to) + sum(spending) - Math.min(0, contributionsMinor));
  const small = spending.filter((s) => s.minor < whole * SMALL);
  if (small.length > 1) {
    spending.splice(0, spending.length, ...spending.filter((s) => !small.includes(s)), {
      id: 'small',
      name: 'Smaller groups',
      minor: sum(small),
      kind: 'spending',
      categories:
        small
          .map((s) => s.categories)
          .filter(Boolean)
          .join(',') || null,
    });
  }
  to.unshift(...spending);
  if (contributionsMinor < 0) {
    to.push({
      id: 'contributions',
      name: 'To Ours',
      minor: -contributionsMinor,
      kind: 'contribution',
      categories: null,
    });
  }
  const left = sum(from) - sum(to);
  const balance = (name: string, minor: number): FlowEnd => ({
    id: 'balance',
    name,
    minor,
    kind: 'balance',
    categories: null,
  });
  if (left > 0) to.push(balance('Left over', left));
  if (left < 0) from.push(balance('From savings', -left));
  return { from, to, totalMinor: sum(from) };
}

export interface Placed extends FlowEnd {
  /** Where it's drawn on its side, and where it meets the middle. */
  y: number;
  middle: number;
  height: number;
}

/** Each end's place down a drawing `height` tall, with room for its label however thin it is. */
export function placeFlow(flow: MoneyFlow, height: number, room = 34) {
  const slots = Math.max(flow.from.length, flow.to.length);
  /** Every end gets at least `room`; what's over that is shared by size. */
  const total = Math.max(1, flow.totalMinor);
  const scale = Math.max(0.0000001, (height - slots * room) / total);
  const barTop = (height - total * scale) / 2;
  const place = (ends: FlowEnd[]): Placed[] => {
    const used = total * scale + ends.length * room;
    let y = (height - used) / 2;
    let middle = barTop;
    return ends.map((e) => {
      const h = e.minor * scale;
      const placed = { ...e, y: y + room / 2, middle, height: h };
      y += h + room;
      middle += h;
      return placed;
    });
  };
  return { from: place(flow.from), to: place(flow.to), bar: { y: barTop, height: total * scale } };
}

/** A band from one bar to another, as thick all the way as the money in it. */
export function ribbon(x1: number, y1: number, x2: number, y2: number, thick: number): string {
  const m = (x1 + x2) / 2;
  return (
    `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2} ` +
    `L${x2},${y2 + thick} C${m},${y2 + thick} ${m},${y1 + thick} ${x1},${y1 + thick} Z`
  );
}
