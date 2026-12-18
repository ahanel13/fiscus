// SPDX-License-Identifier: AGPL-3.0-or-later
import type { InvestmentsOverview } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { ComponentType, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InvestmentsPage } from './investments.js';

// Investments, step 1 (#142): holdings merged by security, cost basis or "—", and accounts shared
// as a balance only. What each member sees is tested in the api.

vi.mock(import('@tanstack/react-router'), async (original) => ({
  ...(await original()),
  useParams: (() => ({ householdId: 'hh' })) as never,
  createLink: ((Link: ComponentType<Record<string, unknown>>) =>
    ({ to, params: _p, search: _s, ...rest }: Record<string, unknown>) => (
      <Link {...rest} href={to} />
    )) as never,
  Link: (({ to, children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => (
    <a {...rest} href={to as string}>
      {children}
    </a>
  )) as never,
  useNavigate: (() => vi.fn()) as never,
  useSearch: (() => ({})) as never,
}));

const overview: InvestmentsOverview = {
  currency: 'USD',
  totalMinor: 1_234_500,
  target: null,
  realEstate: [],
  accounts: [
    {
      id: 'a',
      name: 'Brokerage',
      balanceMinor: 1_000_000,
      detail: true,
      manual: true,
      yours: true,
      ownerIds: ['me'],
      taxTreatment: 'taxable',
      taxTreatmentGuessed: true,
    },
    {
      id: 'b',
      name: 'Sam’s crypto',
      balanceMinor: 234_500,
      detail: false,
      manual: true,
      yours: false,
      ownerIds: ['sam'],
      taxTreatment: 'taxable',
      taxTreatmentGuessed: true,
    },
  ],
  holdings: [
    {
      security: { id: 's', ticker: 'VTI', name: 'Vanguard Total', type: 'etf', currency: 'USD' },
      quantity: '7',
      price: '250',
      priceAsOf: '2026-03-02',
      priceSource: 'trade',
      valueMinor: 175_000,
      costBasisMinor: null,
      gainMinor: null,
      classification: { classes: { us_stocks: 1 }, source: 'fiscus', sector: 'Diversified' },
      positions: [
        {
          accountId: 'a',
          accountName: 'Brokerage',
          quantity: '5',
          costBasisMinor: 110_000,
          valueMinor: 125_000,
          source: 'manual',
        },
        {
          accountId: 'c',
          accountName: 'IRA',
          quantity: '2',
          costBasisMinor: null,
          valueMinor: 50_000,
          source: 'manual',
        },
      ],
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url, 'http://x').pathname;
    if (path.endsWith('/investments')) return new Response(JSON.stringify({ data: overview }));
    if (path.endsWith('/equity')) {
      return new Response(
        JSON.stringify({
          data: { currency: 'USD', grants: [], vestedMinor: 0, unvestedMinor: 0, upcoming: [] },
        }),
      );
    }

    if (path.endsWith('/households/hh')) {
      return new Response(JSON.stringify({ data: { you: { memberId: 'me', role: 'owner' } } }));
    }
    return new Response(JSON.stringify({ data: [] }));
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('InvestmentsPage', () => {
  it('shows holdings merged across accounts, and an unknown basis as “—”', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <InvestmentsPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('VTI')).toBeInTheDocument();
    expect(screen.getByText('Brokerage: 5 · IRA: 2')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Balance only')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a trade' })).toBeInTheDocument();
    // Allocation (#145): VTI is US stocks; Sam's balance-only account isn't broken down.
    expect(screen.getByRole('heading', { name: 'Allocation' })).toBeInTheDocument();
    const bars = screen.getByRole('list', { name: 'Allocation by class' });
    expect(bars).toHaveTextContent('US stocks');
    expect(bars).toHaveTextContent('Not broken down');
    expect(
      screen.getByRole('button', { name: /US stocks: change what VTI is/ }),
    ).toBeInTheDocument();
    // Each account opens its own page.
    expect(screen.getByRole('link', { name: /Sam’s crypto/ })).toHaveAttribute(
      'href',
      '/h/hh/accounts/b',
    );
  });

  it('shows each class against the target mix, and what stands out (#148)', async () => {
    const withTarget = { ...overview, target: { us_stocks: 60, bonds: 40 } };
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url, 'http://x').pathname;
      if (path.endsWith('/investments')) return new Response(JSON.stringify({ data: withTarget }));
      if (path.endsWith('/equity')) {
        return new Response(
          JSON.stringify({
            data: { currency: 'USD', grants: [], vestedMinor: 0, unvestedMinor: 0, upcoming: [] },
          }),
        );
      }

      if (path.endsWith('/households/hh')) {
        return new Response(JSON.stringify({ data: { you: { memberId: 'me', role: 'owner' } } }));
      }
      if (path.endsWith('/preferences')) return new Response(JSON.stringify({ data: {} }));
      return new Response(JSON.stringify({ data: [] }));
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <InvestmentsPage />
      </QueryClientProvider>,
    );
    const bars = await screen.findByRole('list', { name: 'Allocation by class' });
    // Bonds are aimed for and held nowhere: 40 points under.
    expect(bars).toHaveTextContent('Target 40%, 40 points under');
    expect(screen.getByRole('button', { name: 'Change the target mix' })).toBeInTheDocument();
  });
});
