// SPDX-License-Identifier: AGPL-3.0-or-later
import type { HistoryCopy } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../api/client.js';
import { HistoryCopiesPage } from './history-copies.js';

// The read-only copy a departure takes (#257, D38): what's kept, and deleting it whole. What goes
// in it, and that nobody can change it, is tested in the database, the api and the worker.

const HH = '00000000-0000-7000-8000-0000000000aa';
vi.mock(import('@tanstack/react-router'), async (original) => ({
  ...(await original()),
  Link: (({ to, ...rest }: Record<string, unknown>) => <a {...rest} href={String(to)} />) as never,
  createLink: ((Link: ComponentType<Record<string, unknown>>) =>
    ({ to, params: _params, ...rest }: Record<string, unknown>) => (
      <Link {...rest} href={to} />
    )) as never,
  useParams: (() => ({ householdId: HH })) as never,
}));

const copy: HistoryCopy = {
  id: '00000000-0000-7000-8000-0000000000c1',
  fromHouseholdName: 'The Riveras',
  asOf: '2026-12-07',
  createdAt: '2026-12-07T18:00:00Z',
  accounts: [
    { id: 'a1', name: 'Joint checking', type: 'depository', transactionCount: 1240 },
    { id: 'a2', name: 'Ada’s savings', type: 'depository', transactionCount: 0 },
  ],
  statement: {
    currency: 'USD',
    activityHead: { seq: 412, hash: '8878b15a'.padEnd(64, '0') },
    budget: {
      name: 'Household budget',
      months: [
        {
          month: '2026-11',
          lines: [
            { category: 'Groceries', group: 'Food', budgetedMinor: 60000, spentMinor: 58210 },
          ],
        },
      ],
    },
    goals: [
      {
        name: 'House down payment',
        kind: 'save',
        targetMinor: 6000000,
        targetDate: null,
        progressMinor: 2660000,
        done: false,
        archived: false,
        contributions: [
          { name: 'Alex', amountMinor: 1510000 },
          { name: 'Sam', amountMinor: 1150000 },
        ],
      },
    ],
    settleUp: {
      settlements: [
        { date: '2026-10-02', from: 'Ada', to: 'Sam', amountMinor: 4210, kind: 'paid' },
      ],
      finalBalances: [{ memberId: 'm', displayName: 'Ada', amountMinor: 1500, currency: 'USD' }],
    },
    purchases: [{ date: '2026-11-03', name: 'Cinema', amountMinor: -1800, category: 'Fun' }],
  },
};

let copies: HistoryCopy[];
let deleted: string[];

beforeEach(() => {
  resetCsrf();
  copies = [copy];
  deleted = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, 'http://x').pathname;
    const method = init.method ?? 'GET';
    if (path.endsWith('/auth/csrf')) {
      return new Response(JSON.stringify({ data: { csrfToken: 't' } }));
    }
    if (method === 'DELETE') {
      deleted.push(path);
      copies = [];
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ data: copies }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HistoryCopiesPage />
    </QueryClientProvider>,
  );

describe('HistoryCopiesPage', () => {
  it('shows what you kept from a household you left', async () => {
    wrap();
    expect(await screen.findByRole('heading', { name: 'From The Riveras' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Joint checking' })).toHaveAttribute(
      'href',
      `/h/${HH}/accounts/a1`,
    );
    expect(screen.getByText('1,240 transactions')).toBeInTheDocument();
    expect(screen.getByText('Balances only')).toBeInTheDocument();
    expect(screen.getByText('8878 b15a')).toBeInTheDocument();
    expect(screen.getByText(/Ada owed you \$15\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Ada paid Sam/)).toBeInTheDocument();
    expect(screen.getByText('Groceries')).toBeInTheDocument();
    expect(screen.getByText(/Alex \$15,100\.00 · Sam \$11,500\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Cinema/)).toBeInTheDocument();
  });

  it('deletes the whole copy, after you confirm', async () => {
    const user = userEvent.setup();
    wrap();
    await user.click(await screen.findByRole('button', { name: 'Delete this copy' }));
    const confirm = screen.getByRole('alertdialog');
    expect(confirm).toHaveTextContent(/go for good/);
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() =>
      expect(deleted).toEqual([`/api/v1/households/${HH}/history-copies/${copy.id}`]),
    );
    expect(
      await screen.findByText('You haven’t left a household with Fiscus.'),
    ).toBeInTheDocument();
  });
});
