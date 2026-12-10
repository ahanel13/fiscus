// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { describeTrend, parseTrend } from './account-valuation.js';

describe('a value’s yearly change (#152, I13)', () => {
  it('reads a percentage as basis points; empty is none', () => {
    expect(parseTrend('3')).toBe(300);
    expect(parseTrend(' -15% ')).toBe(-1500);
    expect(parseTrend('2.5')).toBe(250);
    expect(parseTrend('')).toBeNull();
    expect(parseTrend('lots')).toBeUndefined();
    expect(parseTrend('80')).toBeUndefined();
  });

  it('says what it does', () => {
    expect(describeTrend(300)).toBe('Grows 3% a year between the values you set.');
    expect(describeTrend(-1500)).toBe('Loses 15% a year between the values you set.');
    expect(describeTrend(null)).toBe('Stays as you set it between updates.');
  });
});
