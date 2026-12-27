// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlow, CashFlowBucket } from '@fiscus/shared';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CashFlowTotalsRow } from './CashFlowTotals.js';

const amounts = (incomeMinor: number, spendingMinor: number) => ({
  incomeMinor,
  spendingMinor,
  contributionsMinor: 0,
  netMinor: incomeMinor - spendingMinor,
});
const week: CashFlowBucket = {
  start: '2025-12-15',
  end: '2025-12-21',
  partial: false,
  ...amounts(120_000, 45_000),
};
const flow: CashFlow = {
  currency: 'USD',
  range: {
    from: '2025-11-01',
    to: '2025-12-21',
    periodEnd: '2025-12-21',
    partial: false,
    granularity: 'week',
    comparison: null,
  },
  buckets: [week],
  totals: amounts(900_000, 700_000),
  contributors: [],
  averages: amounts(128_571, 100_000),
  comparison: null,
  unconverted: [],
};

describe('cash flow totals', () => {
  it('leads with the open period and its average, with the range below', () => {
    render(
      <CashFlowTotalsRow
        flow={flow}
        members={[]}
        lens="all"
        period={week}
        rangeLabel="This year so far"
      />,
    );
    const period = within(screen.getByRole('region', { name: 'This period' }));
    expect(period.getByText('+$1,200.00')).toBeInTheDocument();
    expect(period.getByText('−$450.00')).toBeInTheDocument();
    expect(period.getByText('$1,285.71').parentElement).toHaveTextContent(
      'Average $1,285.71 a week',
    );
    expect(period.queryByText('+$9,000.00')).toBeNull();
    const range = within(screen.getByRole('region', { name: 'The whole range' }));
    expect(range.getByText('+$9,000.00')).toBeInTheDocument();
    expect(range.getByRole('heading')).toHaveTextContent('This year so far · Nov 1');
  });

  it('is the range’s with no period open, as on the dashboard', () => {
    render(<CashFlowTotalsRow flow={flow} members={[]} lens="all" />);
    expect(screen.getByText('+$9,000.00')).toBeInTheDocument();
    expect(screen.queryByText('+$1,200.00')).toBeNull();
    expect(screen.queryByText(/Average/)).toBeNull();
  });
});
