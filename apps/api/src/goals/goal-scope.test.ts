// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { BudgetMonth, Goal } from '@fiscus/shared';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Changing whose a goal is (goals walkthrough G30): the household's becomes yours when it takes only
 * what's yours (claims on accounts you own, a debt you own, purchases that were yours alone), and
 * yours becomes the household's unless it's on a private debt. Its line moves to that scope's budget.
 */
describe('goal scope', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let A: TestClient;
  let B: TestClient;
  let V: TestClient;
  let hh = '';
  const id = { A: '', B: '' };
  const acct = { joint: '', samsSavings: '', alexsCard: '', harbor: '' };
  const budget = { ours: '', alexs: '' };
  const url = (p = '') => `/api/v1/households/${hh}${p}`;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const month = new Date().toISOString().slice(0, 7);
  const setScope = (c: TestClient, goalId: string, scope: 'household' | 'mine') =>
    c.request('PUT', url(`/goals/${goalId}/scope`), { scope });
  const sees = async (c: TestClient, goalId: string) =>
    ((await c.get(url('/goals'))).body.data.goals as Goal[]).some((g) => g.id === goalId);
  const budgetGoals = async (c: TestClient, budgetId: string) =>
    ((await c.get(url(`/budgets/${budgetId}/months/${month}`))).body.data as BudgetMonth).goals.map(
      (g) => g.id,
    );

  beforeAll(async () => {
    tdb = await startTestDatabase();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@scope.test`,
        password: 'scope test Password1!',
        displayName: name,
      });
      return c;
    };
    A = await signup('alex');
    B = await signup('sam');
    V = await signup('vic');
    hh = (
      await A.post('/api/v1/households', {
        name: 'Riveras',
        baseCurrency: 'USD',
        timezone: 'UTC',
        financeStyle: 'hybrid',
      })
    ).body.data.id;
    for (const [c, email, role] of [
      [B, 'sam@scope.test', 'member'],
      [V, 'vic@scope.test', 'viewer'],
    ] as const) {
      const invite = await A.post(url('/invites'), { email, role });
      await c.post('/api/v1/invites/accept', {
        token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
      });
    }
    const members = (await A.get(url('/members'))).body.data as {
      id: string;
      displayName: string;
    }[];
    id.A = members.find((m) => m.displayName === 'alex')!.id;
    id.B = members.find((m) => m.displayName === 'sam')!.id;
    const make = async (c: TestClient, body: Record<string, unknown>) => {
      const r = await c.post(url('/accounts'), body);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data.id as string;
    };
    acct.joint = await make(A, {
      type: 'credit',
      subtype: 'credit_card',
      name: 'Joint Visa',
      visibility: 'full',
      owners: [{ memberId: id.A }, { memberId: id.B }],
      openingBalance: { amountMinor: -300_000, asOf: yesterday },
    });
    acct.alexsCard = await make(A, {
      type: 'credit',
      subtype: 'credit_card',
      name: 'Alex card',
      visibility: 'private',
      openingBalance: { amountMinor: -100_000, asOf: yesterday },
    });
    acct.harbor = await make(A, {
      type: 'depository',
      subtype: 'savings',
      name: 'Harbor Savings',
      visibility: 'full',
      owners: [{ memberId: id.A }, { memberId: id.B }],
      openingBalance: { amountMinor: 1_000_000, asOf: yesterday },
    });
    acct.samsSavings = await make(B, {
      type: 'depository',
      subtype: 'savings',
      name: 'Sam savings',
      visibility: 'private',
      openingBalance: { amountMinor: 500_000, asOf: yesterday },
    });
    budget.ours = (await A.post(url('/budgets'), { amounts: [] })).body.data.id;
    budget.alexs = (await A.post(url('/budgets'), { scope: 'mine', amounts: [] })).body.data.id;
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await tdb?.stop();
  });

  it('makes the household’s pay-down goal on a joint debt yours, with its budget line', async () => {
    const debt = await A.post(url('/goals/pay-down'), { accountId: acct.joint, planMinor: 20_000 });
    expect(debt.status, JSON.stringify(debt.body)).toBe(201);
    const goalId = debt.body.data.id as string;
    expect(debt.body.data.scope).toBe('household');
    expect(await budgetGoals(A, budget.ours)).toContain(goalId);

    const r = await setScope(A, goalId, 'mine');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.scope).toBe('mine');
    // Its line is in Alex's own budget now, and gone from the shared one.
    expect(await budgetGoals(A, budget.alexs)).toContain(goalId);
    expect(await budgetGoals(A, budget.ours)).not.toContain(goalId);
    // Only Alex sees it; everyone sees that it went (the household's activity).
    expect(await sees(B, goalId)).toBe(false);
    const feed = (await B.get(url('/activity'))).body.data as { action: string }[];
    expect(feed.some((e) => e.action === 'goal.made_yours')).toBe(true);

    // And back: everyone sees it again, in the shared budget.
    expect((await setScope(A, goalId, 'household')).status).toBe(200);
    expect(await sees(B, goalId)).toBe(true);
    expect(await budgetGoals(A, budget.ours)).toContain(goalId);
  });

  it('starts a pay-down goal as yours on a debt you alone own, shared or not', async () => {
    const card = await A.post(url('/accounts'), {
      type: 'credit',
      subtype: 'credit_card',
      name: 'Alex shared card',
      visibility: 'full',
      openingBalance: { amountMinor: -80_000, asOf: yesterday },
    });
    const goal = await A.post(url('/goals/pay-down'), { accountId: card.body.data.id });
    expect(goal.status, JSON.stringify(goal.body)).toBe(201);
    expect(goal.body.data.scope).toBe('mine');
    const debts = (await A.get(url('/goals'))).body.data.debts as {
      accountId: string;
      yoursAlone: boolean;
    }[];
    expect(debts.find((d) => d.accountId === card.body.data.id)?.yoursAlone).toBe(true);
    expect(debts.find((d) => d.accountId === acct.joint)?.yoursAlone).toBe(false);
  });

  it('keeps a goal on what isn’t all yours the household’s', async () => {
    const shared = await A.post(url('/goals'), {
      name: 'House',
      targetMinor: 2_000_000,
      claims: [{ accountId: acct.harbor, amountMinor: 100_000 }],
    });
    const goalId = shared.body.data.id as string;
    // Sam claims part of Sam's private savings for it (G7).
    expect(
      (
        await B.request('PUT', url(`/goals/${goalId}/claims/${acct.samsSavings}`), {
          amountMinor: 50_000,
        })
      ).status,
    ).toBe(200);
    expect((await setScope(A, goalId, 'mine')).body.code).toBe('not_all_yours');
    expect((await setScope(V, goalId, 'mine')).status).toBe(403);
    expect(await sees(B, goalId)).toBe(true);
  });

  it('keeps a goal on a private debt yours', async () => {
    const own = await A.post(url('/goals/pay-down'), { accountId: acct.alexsCard, scope: 'mine' });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect((await setScope(A, own.body.data.id, 'household')).body.code).toBe('private_debt');
  });
});
