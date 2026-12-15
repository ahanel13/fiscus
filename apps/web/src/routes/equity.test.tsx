// SPDX-License-Identifier: AGPL-3.0-or-later
import type { EquityOverview } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Equity } from './equity.js';

const overview: EquityOverview = {
  currency: 'USD',
  vestedMinor: 6_000_000,
  unvestedMinor: 18_000_000,
  grants: [
    {
      id: 'g1',
      memberId: 'me',
      yours: true,
      type: 'rsu',
      company: 'Northwind',
      ticker: 'NWND',
      shares: '4800',
      grantDate: '2025-11-15',
      strikePrice: null,
      price: null,
      currency: 'USD',
      vestStart: '2025-11-15',
      cliffMonths: 12,
      vestMonths: 48,
      frequency: 'monthly',
      shared: false,
      valuedAt: { price: '50', asOf: '2026-12-01' },
      vestedShares: '1200',
      unvestedShares: '3600',
      vestedMinor: 6_000_000,
      unvestedMinor: 18_000_000,
      vests: [],
    },
  ],
  upcoming: [
    { grantId: 'g1', company: 'Northwind', date: '2026-12-15', shares: '100', valueMinor: 500_000 },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: overview })));
});
afterEach(() => vi.unstubAllGlobals());

describe('Equity (#149)', () => {
  it('shows unvested beside what’s vested, never as net worth, and the coming vests', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Equity householdId="hh" canAdd />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Northwind')).toBeInTheDocument();
    expect(screen.getByText(/not in net worth until it vests/)).toBeInTheDocument();
    expect(screen.getByText(/1,200 of 4,800 vested/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Upcoming vests' })).toHaveTextContent('100 shares');
    expect(screen.getByRole('button', { name: 'Change the Northwind grant' })).toBeInTheDocument();
  });
});
