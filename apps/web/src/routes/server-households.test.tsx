// SPDX-License-Identifier: AGPL-3.0-or-later
import type { AdminHousehold } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../api/client.js';
import { HouseholdsSection } from './server-households.js';

// Server → Households (ADM-03) and admin ownership recovery (#268). Who may, and what the
// database refuses, is tested in the api and the worker.

const home: AdminHousehold = {
  id: '00000000-0000-7000-8000-0000000000aa',
  name: 'Home',
  status: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  members: [
    {
      memberId: '00000000-0000-7000-8000-000000000001',
      displayName: 'Ann',
      email: 'ann@x.test',
      role: 'owner',
    },
    {
      memberId: '00000000-0000-7000-8000-000000000002',
      displayName: 'Ben',
      email: 'ben@x.test',
      role: 'member',
    },
  ],
  pendingGrant: null,
};
let recovery: boolean;
let posts: { path: string; body: unknown }[];

beforeEach(() => {
  resetCsrf();
  posts = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, 'http://x').pathname;
    if (path.endsWith('/auth/csrf')) {
      return new Response(JSON.stringify({ data: { csrfToken: 't' } }));
    }
    if ((init.method ?? 'GET') !== 'GET') {
      posts.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ data: { grantId: 'g' } }), { status: 201 });
    }
    if (path.endsWith('/admin/settings')) {
      return new Response(JSON.stringify({ data: { 'admin.ownershipRecovery': recovery } }));
    }
    return new Response(JSON.stringify({ data: [home] }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HouseholdsSection />
    </QueryClientProvider>,
  );

describe('HouseholdsSection', () => {
  it('lists who’s in each household, and offers nothing while recovery is off', async () => {
    recovery = false;
    wrap();
    expect(await screen.findByText('Home')).toBeInTheDocument();
    expect(screen.getByText(/ben@x\.test/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make an owner' })).toBeNull();
  });

  it('makes a member an owner, with a reason, once it’s on', async () => {
    recovery = true;
    const user = userEvent.setup();
    wrap();
    await user.click(await screen.findByRole('button', { name: 'Make an owner' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Checked their ID by video call');
    await user.click(within(dialog).getByRole('button', { name: 'Make an owner' }));
    await vi.waitFor(() =>
      expect(posts).toEqual([
        {
          path: `/api/v1/admin/households/${home.id}/ownership-grants`,
          body: { memberId: home.members[1]!.memberId, reason: 'Checked their ID by video call' },
        },
      ]),
    );
  });
});
