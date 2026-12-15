// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { addMonthsTo, grantValueMinor, vestEvents, vestedOn } from './equity.js';

describe('equity vesting (#149)', () => {
  it('vests 4 years monthly after a 1-year cliff: a quarter at the cliff, then monthly', () => {
    const e = vestEvents({
      shares: 4800,
      vestStart: '2026-01-15',
      cliffMonths: 12,
      vestMonths: 48,
      frequency: 'monthly',
    });
    expect(e[0]).toEqual({ date: '2027-01-15', shares: 1200 });
    expect(e[1]).toEqual({ date: '2027-02-15', shares: 100 });
    expect(e).toHaveLength(37);
    expect(e.at(-1)!.date).toBe('2030-01-15');
    expect(e.reduce((s, x) => s + x.shares, 0)).toBe(4800);
    expect(vestedOn(e, '2027-01-14')).toBe(0);
    expect(vestedOn(e, '2027-03-15')).toBe(1400);
  });

  it('vests whole shares, the last taking what’s left; quarterly with no cliff', () => {
    const e = vestEvents({
      shares: 1000,
      vestStart: '2026-03-31',
      cliffMonths: 0,
      vestMonths: 36,
      frequency: 'quarterly',
    });
    expect(e).toHaveLength(12);
    expect(e[0]).toEqual({ date: '2026-06-30', shares: 83 });
    expect(e.every((x) => Number.isInteger(x.shares))).toBe(true);
    expect(e.reduce((s, x) => s + x.shares, 0)).toBe(1000);
  });

  it('keeps a month-end day, or the month’s last', () => {
    expect(addMonthsTo('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsTo('2026-01-31', 2)).toBe('2026-03-31');
  });

  it('values options at their spread, never under water; stock at the price', () => {
    expect(grantValueMinor('nso', 100, 30, 10)).toBe(200_000);
    expect(grantValueMinor('iso', 100, 8, 10)).toBe(0);
    expect(grantValueMinor('rsu', 100, 30, null)).toBe(300_000);
    expect(grantValueMinor('rsu', 100, null, null)).toBeNull();
  });
});
