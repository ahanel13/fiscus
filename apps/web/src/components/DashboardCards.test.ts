// SPDX-License-Identifier: AGPL-3.0-or-later
import type { BudgetSummary, RecurringOccurrence } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { budgetFor, comingUp } from './DashboardCards.js';

describe('dashboard cards', () => {
  it('shows the budget the lens asks for, and never someone else’s', () => {
    const ours = { id: 'o', scope: 'household' } as BudgetSummary;
    const mine = { id: 'm', scope: 'mine' } as BudgetSummary;
    expect(budgetFor([mine, ours], 'all')).toBe(ours);
    expect(budgetFor([mine], 'all')).toBe(mine);
    expect(budgetFor([mine, ours], 'me')).toBe(mine);
    expect(budgetFor([mine], 'shared')).toBeUndefined();
    expect(budgetFor([mine, ours], 'member:x')).toBeUndefined();
  });

  it('lists two weeks of what’s due, and what’s late, across the month’s end', () => {
    const o = (name: string, due: string, status: RecurringOccurrence['status']) =>
      ({ name, due, status }) as RecurringOccurrence;
    const names = comingUp(
      [
        o('Rent', '2027-01-01', 'due'),
        o('Paid', '2026-12-29', 'paid'),
        o('Water', '2026-12-20', 'late'),
        o('Today', '2026-12-27', 'due'),
        o('Last day', '2027-01-09', 'due'),
        o('Too far', '2027-01-10', 'due'),
      ],
      '2026-12-27',
    ).map((x) => x.name);
    expect(names).toEqual(['Water', 'Today', 'Rent', 'Last day']);
  });
});
