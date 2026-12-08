// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ConsentRequest } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../api/client.js';
import { AskToTake, TransferRequestsCard } from './JointTransfer.js';

// Taking a joint account along when moving out (#265, D41). Who may ask and answer is tested in
// the api.

const HH = '00000000-0000-7000-8000-0000000000aa';
const members = [
  { id: 'ada', displayName: 'Ada', isYou: true, role: 'owner' },
  { id: 'sam', displayName: 'Sam', isYou: false, role: 'member' },
];
let requests: ConsentRequest[];
let posts: { path: string; body: unknown }[];

const request = (over: Partial<ConsentRequest>): ConsentRequest => ({
  id: 'r1',
  kind: 'joint_account_transfer',
  requestedByMemberId: 'sam',
  memberId: 'ada',
  accountId: 'joint',
  status: 'pending',
  createdAt: '2026-12-01T00:00:00Z',
  expiresAt: '2026-12-15T00:00:00Z',
  closedAt: null,
  ...over,
});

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
      return new Response(JSON.stringify({ data: request({}) }), { status: 201 });
    }
    if (path.endsWith('/members')) return new Response(JSON.stringify({ data: members }));
    return new Response(JSON.stringify({ data: requests }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const wrap = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

describe('TransferRequestsCard', () => {
  it('shows a request waiting on you, and agrees to it', async () => {
    requests = [request({})];
    const user = userEvent.setup();
    wrap(
      <TransferRequestsCard
        householdId={HH}
        accountNames={new Map([['joint', 'Joint checking']])}
      />,
    );
    expect(await screen.findByText('Asked of you')).toBeInTheDocument();
    expect(screen.getByText('Joint checking')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Agree' }));
    await vi.waitFor(() =>
      expect(posts.map((p) => p.path)).toEqual([
        `/api/v1/households/${HH}/consent-requests/r1/accept`,
      ]),
    );
  });
});

describe('AskToTake', () => {
  it('asks each other owner, and shows their answers', async () => {
    requests = [];
    const user = userEvent.setup();
    wrap(
      <AskToTake
        householdId={HH}
        accountId="joint"
        owners={[{ memberId: 'sam', displayName: 'Sam' }]}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Ask to take it with you' }));
    await vi.waitFor(() =>
      expect(posts).toEqual([
        {
          path: `/api/v1/households/${HH}/consent-requests`,
          body: { kind: 'joint_account_transfer', memberId: 'sam', accountId: 'joint' },
        },
      ]),
    );
  });

  it('shows an answer, and asks again only once it has ended without a yes', async () => {
    requests = [request({ requestedByMemberId: 'ada', memberId: 'sam', status: 'accepted' })];
    wrap(
      <AskToTake
        householdId={HH}
        accountId="joint"
        owners={[{ memberId: 'sam', displayName: 'Sam' }]}
      />,
    );
    expect(await screen.findByText('Sam: Agreed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask to take it with you' })).toBeNull();
  });
});
