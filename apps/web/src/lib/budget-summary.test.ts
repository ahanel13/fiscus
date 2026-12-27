// SPDX-License-Identifier: AGPL-3.0-or-later
import type { BudgetMonthView } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { budgetGlance } from './budget-summary.js';

const view = (v: unknown) => v as BudgetMonthView;

describe('a budget at a glance', () => {
  it('has what’s left and what’s over, whatever the strategy', () => {
    const rows = [
      { categoryId: 'a', leftMinor: 500 },
      { categoryId: 'b', leftMinor: -100 },
      { categoryId: 'c', leftMinor: -300 },
    ];
    const over = [
      { categoryId: 'c', byMinor: 300 },
      { categoryId: 'b', byMinor: 100 },
    ];
    expect(
      budgetGlance(
        view({ strategy: 'category', rows, totals: { spentMinor: 900, leftMinor: 100 } }),
      ),
    ).toEqual({ spentMinor: 900, leftMinor: 100, over });
    expect(
      budgetGlance(
        view({ strategy: 'zero_based', rows, totals: { spentMinor: 900, availableMinor: 100 } }),
      ),
    ).toEqual({ spentMinor: 900, leftMinor: 100, over });
    // What a fixed cost went over by isn't taken from the flexible number, as in the recap.
    expect(
      budgetGlance(
        view({
          strategy: 'flex',
          fixed: rows,
          flexible: { leftMinor: 50 },
          totals: { spentMinor: 900 },
        }),
      ),
    ).toEqual({ spentMinor: 900, leftMinor: 550, over });
    expect(
      budgetGlance(
        view({
          strategy: 'percentage',
          buckets: [
            { targetMinor: 1_000, spentMinor: 400, saving: false },
            { targetMinor: 200, spentMinor: 0, saving: true },
          ],
          totals: { spentMinor: 400 },
        }),
      ),
    ).toEqual({ spentMinor: 400, leftMinor: 600, over: [] });
  });
});
