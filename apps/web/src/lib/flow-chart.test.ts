// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlowBucket } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { axisLabel, flowBars, flowScale, showLabel } from './flow-chart.js';

const bucket = (o: Partial<CashFlowBucket> = {}): CashFlowBucket => ({
  start: '2026-10-01',
  end: '2026-10-31',
  partial: false,
  incomeMinor: 500_000,
  spendingMinor: 300_000,
  contributionsMinor: 0,
  netMinor: 200_000,
  ...o,
});

describe('cash flow chart', () => {
  it('puts contributions beside whichever way they went', () => {
    const b = bucket({ contributionsMinor: -260_000 });
    expect(flowBars(b, null).map((x) => x.key)).toEqual(['in', 'out']);
    expect(flowBars(b, 'in').map((x) => x.key)).toEqual(['in', 'contributions', 'out']);
    expect(flowBars(b, 'out').at(-1)).toEqual({ key: 'contributions', minor: 260_000 });
  });

  it('covers every bar and a net below zero, with zero on the scale', () => {
    const { ticks, y } = flowScale([bucket({ incomeMinor: 0, netMinor: -300_000 })]);
    expect(ticks).toContain(0);
    expect(y(-300_000)).toBeLessThanOrEqual(100);
    expect(y(300_000)).toBeGreaterThanOrEqual(0);
    expect(y(300_000)).toBeLessThan(y(0));
    // Nothing at all still draws a baseline.
    const none = flowScale([bucket({ incomeMinor: 0, spendingMinor: 0, netMinor: 0 })]);
    expect(none.y(0)).toBe(100);
  });

  it('thins the labels, keeping the latest', () => {
    const shown = Array.from({ length: 31 }, (_, i) => i).filter((i) => showLabel(i, 31, 8));
    expect(shown.length).toBeLessThanOrEqual(8);
    expect(shown.at(-1)).toBe(30);
    expect([0, 1, 2].every((i) => showLabel(i, 3, 8))).toBe(true);
  });

  it('labels a period by its size', () => {
    expect(axisLabel('2026-10-01', 'month', 'en-US')).toBe('Oct');
    expect(axisLabel('2026-10-01', 'quarter', 'en-US')).toBe('Oct–Dec');
    expect(axisLabel('2025-12-01', 'month', 'en-US', true)).toBe('Dec 2025');
    expect(axisLabel('2026-10-05', 'week', 'en-US')).toBe('Oct 5');
    expect(axisLabel('2026-01-01', 'year', 'en-US')).toBe('2026');
  });
});
