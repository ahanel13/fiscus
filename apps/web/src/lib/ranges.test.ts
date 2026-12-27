// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  bucketLabel,
  formatSpan,
  granularityToAsk,
  periodLabel,
  rangeName,
  rangeParams,
  readSelection,
} from './ranges.js';

describe('range selections', () => {
  it('reads valid selections from the URL or a preference, and drops invalid ones', () => {
    expect(readSelection({ range: 'ytd' })).toEqual({ range: 'ytd', compare: 'none' });
    expect(
      readSelection({
        range: 'custom',
        from: '2026-01-01',
        to: '2026-03-31',
        granularity: 'month',
        compare: 'previous_period',
      }),
    ).toEqual({
      range: 'custom',
      from: '2026-01-01',
      to: '2026-03-31',
      granularity: 'month',
      compare: 'previous_period',
    });
    expect(
      readSelection({ range: 'custom', from: '2026-03-31', to: '2026-01-01' }),
    ).toBeUndefined(); // backwards
    expect(readSelection({ range: 'forever' })).toBeUndefined();
    expect(readSelection({ range: 'ytd', granularity: 'hourly', compare: 'sideways' })).toEqual({
      range: 'ytd',
      compare: 'none',
    });
    expect(readSelection(undefined)).toBeUndefined();
  });

  it('builds API parameters', () => {
    expect(rangeParams({ range: 'last_30d', compare: 'none' }).toString()).toBe('range=last_30d');
    expect(
      rangeParams(
        { range: 'custom', from: '2026-01-01', to: '2026-01-31', compare: 'previous_period' },
        'week',
      ).toString(),
    ).toBe('range=custom&from=2026-01-01&to=2026-01-31&granularity=week&compare=previous_period');
  });

  it('formats spans briefly, adding the year only when needed', () => {
    expect(formatSpan('2026-09-07', '2026-10-06', 2026)).toMatch(/Sep 7 – Oct 6$/);
    expect(formatSpan('2025-12-15', '2026-01-14', 2026)).toMatch(/2025.*2026/);
    expect(formatSpan('2026-10-06', '2026-10-06', 2026)).toMatch(/^Oct 6$/);
  });

  it('labels whole-month buckets by month', () => {
    expect(bucketLabel('2026-05-01', '2026-05-31', 2026)).toBe('May');
    expect(bucketLabel('2025-12-01', '2025-12-31', 2026)).toMatch(/December 2025/);
    expect(bucketLabel('2026-10-01', '2026-10-06', 2026)).toMatch(/Oct 1 – Oct 6/);
  });
});

describe('report periods', () => {
  const name = (
    start: string,
    end: string,
    g: 'week' | 'month' | 'quarter' | 'year',
    cutOff = false,
  ) => periodLabel({ start, end }, g, { cutOff, thisYear: 2026 }).replace(/\s/g, ' '); // thin spaces

  it('names a month and a year even before they’re over, unless the range cuts them off', () => {
    expect(name('2026-12-01', '2026-12-27', 'month')).toBe('December');
    expect(name('2025-12-01', '2025-12-31', 'month')).toBe('December 2025');
    expect(name('2026-01-01', '2026-12-27', 'year')).toBe('2026');
    expect(name('2026-04-01', '2026-04-10', 'month', true)).toBe('Apr 1 – 10');
  });

  it('says the month once for a week inside it', () => {
    expect(name('2026-12-21', '2026-12-27', 'week')).toBe('Dec 21 – 27');
    expect(name('2026-11-30', '2026-12-06', 'week')).toBe('Nov 30 – Dec 6');
  });

  it('calls a range by its name, and says when it isn’t over', () => {
    expect(rangeName({ range: 'this_year', compare: 'none' }, true)).toBe('This year so far');
    expect(rangeName({ range: 'this_year', compare: 'none' }, false)).toBe('This year');
    expect(rangeName({ range: 'last_6m', compare: 'none' }, true)).toBe('Last 6 months');
  });

  it('asks for all time in the chosen granularity only, not one guessed without the data', () => {
    expect(granularityToAsk({ range: 'all_time', compare: 'none' }, 'day')).toBeUndefined();
    expect(
      granularityToAsk({ range: 'all_time', compare: 'none', granularity: 'year' }, 'day'),
    ).toBe('year');
    expect(granularityToAsk({ range: 'last_6m', compare: 'none' }, 'month')).toBe('month');
  });
});
