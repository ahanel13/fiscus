// SPDX-License-Identifier: AGPL-3.0-or-later
import type { BudgetMonthView } from '@fiscus/shared';

/** What a budget's month comes to, whatever its strategy, for the dashboard. */
export interface BudgetGlance {
  spentMinor: number;
  leftMinor: number;
  /** Categories past what they had, most first. Buckets have no limits per category (D10). */
  over: { categoryId: string; byMinor: number }[];
}

/** The same "left" as the weekly recap's (bills walkthrough §8). */
export function budgetGlance(v: BudgetMonthView): BudgetGlance {
  const past = (rows: { categoryId: string; leftMinor: number }[]) =>
    rows
      .filter((r) => r.leftMinor < 0)
      .map((r) => ({ categoryId: r.categoryId, byMinor: -r.leftMinor }))
      .sort((a, b) => b.byMinor - a.byMinor);
  switch (v.strategy) {
    case 'category':
      return {
        spentMinor: v.totals.spentMinor,
        leftMinor: v.totals.leftMinor,
        over: past(v.rows),
      };
    case 'zero_based':
      return {
        spentMinor: v.totals.spentMinor,
        leftMinor: v.totals.availableMinor,
        over: past(v.rows),
      };
    case 'flex':
      return {
        spentMinor: v.totals.spentMinor,
        leftMinor: v.flexible.leftMinor + v.fixed.reduce((s, f) => s + Math.max(0, f.leftMinor), 0),
        over: past(v.fixed),
      };
    case 'percentage':
      return {
        spentMinor: v.totals.spentMinor,
        leftMinor: v.buckets
          .filter((b) => !b.saving)
          .reduce((s, b) => s + b.targetMinor - b.spentMinor, 0),
        over: [],
      };
  }
}
