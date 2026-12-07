// SPDX-License-Identifier: AGPL-3.0-or-later
import type { AccessToken, Membership } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../api/client.js';
import { AccessTokensCard } from './AccessTokens.js';

// Access tokens (#26, TOK-01): make one, see it once with what to paste, revoke it. Who may, and
// what a token can do, is tested in the database and the api.

const HH = '00000000-0000-7000-8000-0000000000aa';
const memberships: Membership[] = [
  { householdId: HH, householdName: 'The Riveras', memberId: 'm1', role: 'member' },
];
const TOKEN = `fsc_${'a'.repeat(43)}`;

let tokens: AccessToken[];
let requests: { method: string; path: string; body: unknown }[];

beforeEach(() => {
  resetCsrf();
  requests = [];
  tokens = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, 'http://x').pathname;
    const method = init.method ?? 'GET';
    if (path.endsWith('/auth/csrf')) {
      return new Response(JSON.stringify({ data: { csrfToken: 't' } }));
    }
    if (method === 'GET') return new Response(JSON.stringify({ data: tokens }));
    requests.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (method === 'DELETE') {
      tokens = [];
      return new Response(null, { status: 204 });
    }
    const made = {
      id: 't1',
      name: 'Laptop',
      scope: 'read',
      prefix: TOKEN.slice(0, 8),
      memberId: 'm1',
      mine: true,
      createdAt: '2026-12-07T20:00:00Z',
      expiresAt: '2027-03-07T20:00:00Z',
      lastUsedAt: null,
    } satisfies AccessToken;
    tokens = [made];
    return new Response(JSON.stringify({ data: { ...made, token: TOKEN } }), { status: 201 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccessTokensCard memberships={memberships} />
    </QueryClientProvider>,
  );

describe('AccessTokensCard', () => {
  it('makes a token, shows it once with what to paste, and revokes it', async () => {
    const user = userEvent.setup();
    wrap();
    expect(await screen.findByText('No tokens yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New token' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Laptop');
    await user.click(screen.getByRole('button', { name: 'Make token' }));
    expect(requests).toEqual([
      {
        method: 'POST',
        path: `/api/v1/households/${HH}/access-tokens`,
        body: { name: 'Laptop', scope: 'read', expiresInDays: 90 },
      },
    ]);
    const made = await screen.findByRole('dialog', { name: 'Your token for Laptop' });
    expect(made).toHaveTextContent('it won’t be shown again');
    expect(made).toHaveTextContent(TOKEN);
    expect(made).toHaveTextContent(/claude mcp add --transport http fiscus .*\/api\/v1\/mcp/);
    await user.click(within(made).getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(TOKEN)).not.toBeInTheDocument();

    expect(await screen.findByText('Laptop')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Revoke' }),
    );
    await vi.waitFor(() =>
      expect(requests.at(-1)).toEqual({
        method: 'DELETE',
        path: `/api/v1/households/${HH}/access-tokens/t1`,
        body: null,
      }),
    );
  });
});
