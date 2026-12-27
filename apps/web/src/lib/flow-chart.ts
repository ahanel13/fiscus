// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlowBucket, Granularity } from '@fiscus/shared';
import { niceTicks } from './balance-chart.js';

// The geometry and labels of cash flow's bars: pure, so they're tested without a browser.

export interface FlowBar {
  key: 'in' | 'contributions' | 'out';
  minor: number;
}

/** A period's bars, in the order the totals are: contributions beside whichever way they went. */
export function flowBars(b: CashFlowBucket, contributions: 'in' | 'out' | null): FlowBar[] {
  const moved: FlowBar = { key: 'contributions', minor: Math.abs(b.contributionsMinor ?? 0) };
  return [
    { key: 'in', minor: b.incomeMinor ?? 0 },
    ...(contributions === 'in' ? [moved] : []),
    { key: 'out', minor: b.spendingMinor ?? 0 },
    ...(contributions === 'out' ? [moved] : []),
  ];
}

/** Round gridlines covering every bar and net, always with zero; `y` is 0–100 from the top. */
export function flowScale(buckets: CashFlowBucket[]) {
  const values = buckets.flatMap((b) => [
    b.incomeMinor ?? 0,
    b.spendingMinor ?? 0,
    Math.abs(b.contributionsMinor ?? 0),
    b.netMinor ?? 0,
  ]);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const ticks = max === min ? [0, 100] : niceTicks(min, max);
  const lo = ticks[0]!;
  const hi = ticks.at(-1)!;
  return { ticks, y: (minor: number) => 100 - ((minor - lo) / (hi - lo)) * 100 };
}

/** Show every nth label, so at most `most` of them share the axis, always with the last. */
export const showLabel = (index: number, count: number, most: number) =>
  (count - 1 - index) % Math.ceil(count / most) === 0;

/** A period on the axis: "Oct", "Oct–Dec", "2026", or the day it starts. */
export function axisLabel(
  start: string,
  granularity: Granularity,
  locale?: string,
  /** The periods span more than a year, so a month needs saying which. */
  years = false,
): string {
  const d = new Date(`${start}T00:00:00Z`);
  if (granularity === 'year') return String(d.getUTCFullYear());
  if (granularity === 'quarter') {
    const month = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 1));
    return `${month.format(d)}–${month.format(last)}${years ? ` ${last.getUTCFullYear()}` : ''}`;
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    ...(granularity === 'day' || granularity === 'week'
      ? { day: 'numeric' }
      : years
        ? { year: 'numeric' }
        : {}),
    timeZone: 'UTC',
  }).format(d);
}
