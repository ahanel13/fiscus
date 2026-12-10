// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { trendDays } from './value-trend.js';

describe('trendDays (#152, I13)', () => {
  it('grows a value from its anchor to today, compounded daily', () => {
    const days = trendDays([{ asOf: '2025-12-08', amountMinor: 40_000_000 }], 300, '2026-12-08');
    expect(days).toHaveLength(365);
    expect(days[0]!.asOf).toBe('2025-12-09');
    // A year at 3%.
    expect(days.at(-1)).toEqual({ asOf: '2026-12-08', balanceMinor: 41_200_000 });
  });

  it('stops at the next value set, and carries on from it', () => {
    const days = trendDays(
      [
        { asOf: '2026-01-01', amountMinor: 2_000_000 },
        { asOf: '2026-01-04', amountMinor: 1_000_000 },
      ],
      -1500,
      '2026-01-05',
    );
    expect(days.map((d) => d.asOf)).toEqual(['2026-01-02', '2026-01-03', '2026-01-05']);
    expect(days[0]!.balanceMinor).toBeLessThan(2_000_000);
    expect(days[2]!.balanceMinor).toBe(Math.round(1_000_000 * 0.85 ** (1 / 365)));
  });

  it('writes nothing for an anchor today, or a rate that would end below nothing', () => {
    expect(trendDays([{ asOf: '2026-01-05', amountMinor: 1 }], 300, '2026-01-05')).toEqual([]);
    expect(trendDays([{ asOf: '2026-01-01', amountMinor: 1 }], -10_000, '2026-01-05')).toEqual([]);
  });
});
