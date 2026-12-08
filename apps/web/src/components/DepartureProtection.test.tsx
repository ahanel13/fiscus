// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DepartureProtection, HouseholdMember } from '@fiscus/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../api/client.js';
import { DepartureProtectionCard } from './DepartureProtection.js';

// Departure protection (#258, HH-15, D40): what's frozen, turning it on, and agreeing to end it.
// Who may, and what the database refuses, is tested in the api.

const HH = '00000000-0000-7000-8000-0000000000aa';
const members = [
  { id: 'ada', displayName: 'Ada', isYou: true, role: 'owner' },
  { id: 'sam', displayName: 'Sam', isYou: false, role: 'member' },
] as unknown as HouseholdMember[];

let current: DepartureProtection | null;
let requests: { method: string; path: string; body: unknown }[];

beforeEach(() => {
  resetCsrf();
  requests = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, 'http://x').pathname;
    const method = init.method ?? 'GET';
    if (path.endsWith('/auth/csrf')) {
      return new Response(JSON.stringify({ data: { csrfToken: 't' } }));
    }
    if (method !== 'GET') {
      requests.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ data: null }), { status: 201 });
    }
    return new Response(JSON.stringify({ data: current }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const wrap = (canStart = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DepartureProtectionCard
        householdId={HH}
        members={members}
        canStart={canStart}
        today="2026-12-08"
      />
    </QueryClientProvider>,
  );

describe('DepartureProtectionCard', () => {
  it('turns it on for who’s leaving, from a day no later than today', async () => {
    current = null;
    const user = userEvent.setup();
    wrap();
    const start = await screen.findByRole('button', { name: 'Turn on departure protection' });
    expect(start).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Sam' }));
    await user.click(start);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Turn it on' }),
    );
    await vi.waitFor(() =>
      expect(requests).toEqual([
        {
          method: 'POST',
          path: `/api/v1/households/${HH}/departure-protection`,
          body: { frozenBefore: '2026-12-08', departingMemberIds: ['sam'] },
        },
      ]),
    );
  });

  it('offers viewers nothing to turn on', async () => {
    current = null;
    wrap(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'Turn on departure protection' })).toBeNull();
  });

  it('says what’s frozen and who it waits on, and lets you agree to end it', async () => {
    current = {
      id: 'p',
      frozenBefore: '2026-11-01',
      startedBy: { memberId: 'sam', displayName: 'Sam' },
      startedAt: '2026-12-01T00:00:00Z',
      endsAt: '2027-03-01T00:00:00Z',
      departing: [{ memberId: 'sam', displayName: 'Sam' }],
      agreed: [{ memberId: 'sam', displayName: 'Sam' }],
      waitingFor: [{ memberId: 'ada', displayName: 'Ada' }],
      canAgree: true,
    };
    const user = userEvent.setup();
    wrap();
    expect(await screen.findByText('Departure protection is on')).toBeInTheDocument();
    expect(screen.getByText(/Sam turned it on for Sam leaving/)).toBeInTheDocument();
    expect(screen.getByText('Waiting for: Ada.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Agree to end it' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Agree to end it' }),
    );
    await vi.waitFor(() =>
      expect(requests.map((r) => r.path)).toEqual([
        `/api/v1/households/${HH}/departure-protection/agree-to-end`,
      ]),
    );
  });
});
