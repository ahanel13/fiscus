// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type {
  BudgetMonth,
  CategoryLimitsMonth,
  Goal,
  GoalSpendPreview,
  Transaction,
} from '@fiscus/shared';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Spending from a goal (#139; goals and budgets G6, G14, goals walkthrough §7, G20): a purchase paid
 * from a savings goal lowers its claims, bank accounts before investments and the largest first, or
 * the accounts you choose first. In the budget it shows in its category and counts against nothing;
 * what the goal can't cover counts as ordinary spending. Unlinking, deleting or splitting it gives
 * back what it took, as far as each account has free (G3).
 */
describe('spending from a goal', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let A: TestClient;
  let B: TestClient;
  let V: TestClient;
  let hh = '';
  let budgetId = '';
  const id = { A: '', B: '', V: '' };
  const acct = { harbor: '', alexs: '', brokerage: '', visa: '', alexCard: '' };
  const goal = { trip: '', bike: '', debt: '' };
  const cat = { flights: '', salary: '', transfer: '' };
  const url = (p = '') => `/api/v1/households/${hh}${p}`;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const thisMonth = today.slice(0, 7);

  const goalOf = async (goalId: string, c = A): Promise<Goal> =>
    ((await c.get(url('/goals'))).body.data.goals as Goal[]).find((g) => g.id === goalId)!;
  const claimOn = (g: Goal, accountId: string) => g.claims.find((c) => c.accountId === accountId);
  const purchase = async (
    accountId: string,
    amountMinor: number,
    displayName = 'Japan Airlines',
    categoryId: string | null = cat.flights,
    c = A,
  ): Promise<string> => {
    const r = await c.post(url('/transactions'), {
      accountId,
      date: today,
      amountMinor,
      displayName,
      categoryId,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data.id;
  };
  const spend = (c: TestClient, txnId: string, body: object) =>
    c.request('PUT', url(`/transactions/${txnId}/goal-spend`), body);
  const txn = async (txnId: string, c = A): Promise<Transaction> =>
    (await c.get(url(`/transactions/${txnId}`))).body.data;
  const budget = async (): Promise<BudgetMonth> => {
    const r = await A.get(url(`/budgets/${budgetId}/months/${thisMonth}`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.data;
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@spend.test`,
        password: 'spend test Password1!',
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
      [B, 'sam@spend.test', 'member'],
      [V, 'vic@spend.test', 'viewer'],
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
    const keys = { alex: 'A', sam: 'B', vic: 'V' } as const;
    for (const m of members) id[keys[m.displayName as keyof typeof keys]] = m.id;
    const make = async (body: Record<string, unknown>) => {
      const r = await A.post(url('/accounts'), { type: 'depository', ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data.id as string;
    };
    const joint = [{ memberId: id.A }, { memberId: id.B }];
    acct.harbor = await make({
      name: 'Harbor Savings',
      subtype: 'savings',
      visibility: 'full',
      owners: joint,
      openingBalance: { amountMinor: 1000000, asOf: yesterday },
    });
    acct.alexs = await make({
      name: 'Alex savings',
      subtype: 'savings',
      visibility: 'private',
      openingBalance: { amountMinor: 300000, asOf: yesterday },
    });
    acct.brokerage = await make({
      name: 'Brokerage',
      type: 'investment',
      subtype: 'brokerage',
      visibility: 'full',
      owners: joint,
      openingBalance: { amountMinor: 2000000, asOf: yesterday },
    });
    acct.visa = await make({
      name: 'Visa',
      type: 'credit',
      subtype: 'credit_card',
      visibility: 'full',
      owners: joint,
      openingBalance: { amountMinor: -10000, asOf: yesterday },
    });
    acct.alexCard = await make({
      name: 'Alex card',
      type: 'credit',
      subtype: 'credit_card',
      visibility: 'full',
      openingBalance: { amountMinor: 0, asOf: yesterday },
    });
    const cats = (
      (await A.get(url('/categories'))).body.data as {
        kind: string;
        categories: { id: string; name: string }[];
      }[]
    ).flatMap((g) => g.categories.map((c) => ({ ...c, kind: g.kind })));
    cat.flights = cats.find((c) => c.name === 'Flights')!.id;
    cat.salary = cats.find((c) => c.kind === 'income')!.id;
    cat.transfer = cats.find((c) => c.kind === 'transfer')!.id;

    // The trip draws on Harbor Savings, Alex's private savings and the brokerage (G2).
    const trip = await A.post(url('/goals'), {
      name: 'Japan trip',
      targetMinor: 1000000,
      claims: [
        { accountId: acct.harbor, amountMinor: 320000 },
        { accountId: acct.alexs, amountMinor: 50000 },
        { accountId: acct.brokerage, percentBps: 1000 },
      ],
    });
    expect(trip.status, JSON.stringify(trip.body)).toBe(201);
    goal.trip = trip.body.data.id;
    const bike = await A.post(url('/goals'), {
      name: 'Alex’s bike',
      scope: 'mine',
      targetMinor: 150000,
      claims: [{ accountId: acct.alexs, amountMinor: 100000 }],
    });
    expect(bike.status, JSON.stringify(bike.body)).toBe(201);
    goal.bike = bike.body.data.id;
    const debt = await A.post(url('/goals/pay-down'), { accountId: acct.visa });
    expect(debt.status, JSON.stringify(debt.body)).toBe(201);
    goal.debt = debt.body.data.id;
    budgetId = (await A.post(url('/budgets'), { amounts: [] })).body.data.id;
    const limit = await A.request(
      'PUT',
      url(`/budgets/${budgetId}/months/${thisMonth}/amounts/${cat.flights}`),
      { amountMinor: 30000 },
    );
    expect(limit.status, JSON.stringify(limit.body)).toBe(204);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await tdb?.stop();
  });

  it('previews, then lowers the largest bank-account claim first (G20)', async () => {
    const flights = await purchase(acct.visa, -184000);
    const preview = await A.post(url(`/transactions/${flights}/goal-spend/preview`), {
      goalId: goal.trip,
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data as GoalSpendPreview).toEqual({
      goalId: goal.trip,
      coveredMinor: 184000,
      uncoveredMinor: 0,
      draws: [
        {
          accountId: acct.harbor,
          accountName: 'Harbor Savings',
          beforeMinor: 320000,
          afterMinor: 136000,
        },
      ],
    });
    // A preview changes nothing.
    expect(claimOn(await goalOf(goal.trip), acct.harbor)?.amountMinor).toBe(320000);

    const r = await spend(A, flights, { goalId: goal.trip });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body.data as Transaction).goalSpend).toEqual({
      goalId: goal.trip,
      goalName: 'Japan trip',
      coveredMinor: 184000,
      draws: [{ accountId: acct.harbor, accountName: 'Harbor Savings', amountMinor: 184000 }],
      byRule: false,
    });
    const trip = await goalOf(goal.trip);
    expect(claimOn(trip, acct.harbor)?.amountMinor).toBe(136000);
    expect(claimOn(trip, acct.alexs)?.amountMinor).toBe(50000);
    // Its history shows it as spent, not as its claims changing (G17).
    const progress = await A.get(url(`/goals/${goal.trip}/progress`));
    expect(progress.status, JSON.stringify(progress.body)).toBe(200);
    expect(progress.body.data.months.at(-1)).toMatchObject({ spentMinor: 184000 });
  });

  it('shows it in its category, counted against nothing (G6)', async () => {
    const m = await budget();
    const flights = (m.view as CategoryLimitsMonth).rows.find((r) => r.categoryId === cat.flights)!;
    expect(flights).toMatchObject({ budgetedMinor: 30000, spentMinor: 0, leftMinor: 30000 });
    expect(m.fromGoals).toEqual([
      { categoryId: cat.flights, goalId: goal.trip, goalName: 'Japan trip', amountMinor: 184000 },
    ]);
  });

  it('takes from the accounts you choose first, and a percentage gives up its share', async () => {
    const hotel = await purchase(acct.visa, -100000, 'Ryokan');
    const r = await spend(A, hotel, { goalId: goal.trip, accountIds: [acct.brokerage] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 10% of $20,000 is $2,000: $1,000 of it is half, so 5% is left.
    expect(claimOn(await goalOf(goal.trip), acct.brokerage)?.percentBps).toBe(500);
    // Taken back: the percentage is whole again.
    expect((await A.request('DELETE', url(`/transactions/${hotel}/goal-spend`))).status).toBe(204);
    expect(claimOn(await goalOf(goal.trip), acct.brokerage)?.percentBps).toBe(1000);
    expect((await txn(hotel)).goalSpend).toBeNull();
    await A.request('DELETE', url(`/transactions/${hotel}`));
  });

  it('counts what the goal can’t cover as ordinary spending', async () => {
    const big = await A.post(url('/goals'), {
      name: 'Weekend away',
      targetMinor: 100000,
      claims: [{ accountId: acct.harbor, amountMinor: 20000 }],
    });
    const away = big.body.data.id as string;
    const train = await purchase(acct.visa, -50000, 'Train');
    const r = await spend(A, train, { goalId: away });
    expect((r.body.data as Transaction).goalSpend?.coveredMinor).toBe(20000);
    // Its claim went to nothing, so the goal no longer draws on Harbor Savings.
    expect(claimOn(await goalOf(away), acct.harbor)).toBeUndefined();
    const flights = ((await budget()).view as CategoryLimitsMonth).rows.find(
      (row) => row.categoryId === cat.flights,
    )!;
    expect(flights.spentMinor).toBe(30000);
    // Unlinked, the claim comes back as it was.
    expect((await A.request('DELETE', url(`/transactions/${train}/goal-spend`))).status).toBe(204);
    expect(claimOn(await goalOf(away), acct.harbor)?.amountMinor).toBe(20000);
    await A.request('DELETE', url(`/transactions/${train}`));
  });

  it('pays only for purchases, and only from savings goals (G14)', async () => {
    const shoes = await purchase(acct.visa, -5000, 'Shoes', null);
    expect((await spend(A, shoes, { goalId: goal.debt })).body.code).toBe('not_a_savings_goal');
    const refund = await purchase(acct.visa, 5000, 'Refund', null);
    expect((await spend(A, refund, { goalId: goal.trip })).body.code).toBe('not_a_purchase');
    const moved = await purchase(acct.harbor, -5000, 'To checking', cat.transfer);
    expect((await spend(A, moved, { goalId: goal.trip })).body.code).toBe('not_a_purchase');
    const pay = await purchase(acct.alexs, -5000, 'Payroll fix', cat.salary);
    expect((await spend(A, pay, { goalId: goal.trip })).status).toBe(200);
    await A.request('DELETE', url(`/transactions/${pay}/goal-spend`));
  });

  it('lets anyone who can categorize it pay from an Ours goal, private accounts included (G7)', async () => {
    const snacks = await purchase(acct.visa, -360000, 'Shinkansen');
    // Sam doesn't own Alex's savings, but the trip's claim on it comes down all the same; Sam
    // sees the claim and never the account (G7).
    const r = await spend(B, snacks, { goalId: goal.trip, accountIds: [acct.alexs] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const paid = (r.body.data as Transaction).goalSpend!;
    expect(paid.draws).toContainEqual({
      accountId: acct.alexs,
      accountName: null,
      amountMinor: 50000,
    });
    expect(paid.coveredMinor).toBe(360000);
    const trip = await goalOf(goal.trip);
    expect(claimOn(trip, acct.alexs)).toBeUndefined();
    // Then Harbor Savings' $1,360.00, all of it, then the brokerage for the rest.
    expect(claimOn(trip, acct.harbor)).toBeUndefined();
    expect(claimOn(trip, acct.brokerage)?.percentBps).toBe(130);
    expect((await spend(V, snacks, { goalId: goal.trip })).status).toBe(403);
    // Undone by Sam: Alex's claim is back, as far as there's room.
    expect((await B.request('DELETE', url(`/transactions/${snacks}/goal-spend`))).status).toBe(204);
    expect(claimOn(await goalOf(goal.trip), acct.alexs)?.amountMinor).toBe(50000);
    await A.request('DELETE', url(`/transactions/${snacks}`));
  });

  it('pays from a goal of your own only for what’s yours alone, and keeps it yours (G15)', async () => {
    const shared = await purchase(acct.visa, -20000, 'Bike shop');
    expect((await spend(A, shared, { goalId: goal.bike })).body.code).toBe('not_yours_alone');
    const own = await purchase(acct.alexCard, -20000, 'Bike shop');
    expect((await spend(A, own, { goalId: goal.bike })).status).toBe(200);
    expect(claimOn(await goalOf(goal.bike), acct.alexs)?.amountMinor).toBe(80000);
    // Sam sees the card, not the goal: nothing says what paid.
    expect((await txn(own, B)).goalSpend).toBeNull();
    expect((await spend(B, own, { goalId: goal.bike })).status).toBe(404);
  });

  it('gives back what a deleted purchase took', async () => {
    const t = await purchase(acct.visa, -10000, 'Cancelled tour');
    await spend(A, t, { goalId: goal.trip });
    const before = claimOn(await goalOf(goal.trip), acct.harbor)!.amountMinor!;
    expect((await A.request('DELETE', url(`/transactions/${t}`))).status).toBe(204);
    expect(claimOn(await goalOf(goal.trip), acct.harbor)?.amountMinor).toBe(before + 10000);
  });

  it('pays from a goal by rule, and a household rule names only the household’s goals', async () => {
    const own = await A.post(url('/rules'), {
      conditions: { description: { op: 'contains', value: 'Japan Rail' } },
      actions: { goalId: goal.bike },
    });
    expect(own.body.code).toBe('invalid_goal');
    const debt = await A.post(url('/rules'), {
      conditions: { description: { op: 'contains', value: 'Japan Rail' } },
      actions: { goalId: goal.debt },
    });
    expect(debt.body.code).toBe('invalid_goal');
    const rule = await A.post(url('/rules'), {
      conditions: { description: { op: 'contains', value: 'Japan Rail' } },
      actions: { goalId: goal.trip },
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    const t = await purchase(acct.visa, -8000, 'JAPAN RAIL PASS');
    const preview = await A.post(url('/rules/preview'), {
      conditions: { description: { op: 'contains', value: 'Japan Rail' } },
      actions: { goalId: goal.trip },
    });
    expect(preview.body.data.changes[0].changes).toEqual({ goalId: [null, goal.trip] });
    const applied = await A.post(url(`/rules/${rule.body.data.id}/apply`), {});
    expect(applied.body.data).toEqual({ changed: 1 });
    expect((await txn(t)).goalSpend).toMatchObject({
      goalId: goal.trip,
      coveredMinor: 8000,
      byRule: true,
    });
    // Already paid from it: nothing more to do.
    const again = await A.post(url(`/rules/${rule.body.data.id}/apply`), {});
    expect(again.body.data).toEqual({ changed: 0 });
  });

  it('lets a household rule pay from your own goal when you’re the only one in it', async () => {
    const C = new TestClient(app);
    await C.post('/api/v1/auth/signup', {
      email: 'solo@spend.test',
      password: 'spend test Password1!',
      displayName: 'solo',
    });
    const solo = (
      await C.post('/api/v1/households', {
        name: 'Solo',
        baseCurrency: 'USD',
        timezone: 'UTC',
        financeStyle: 'hybrid',
      })
    ).body.data.id as string;
    const at = (p: string) => `/api/v1/households/${solo}${p}`;
    const savings = (
      await C.post(at('/accounts'), {
        type: 'depository',
        subtype: 'savings',
        name: 'Savings',
        openingBalance: { amountMinor: 100000, asOf: yesterday },
      })
    ).body.data.id as string;
    const own = await C.post(at('/goals'), {
      name: 'Bike',
      scope: 'mine',
      targetMinor: 90000,
      claims: [{ accountId: savings, amountMinor: 50000 }],
    });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const rule = await C.post(at('/rules'), {
      conditions: { description: { op: 'contains', value: 'Bike shop' } },
      actions: { goalId: own.body.data.id },
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    const t = await C.post(at('/transactions'), {
      accountId: savings,
      date: today,
      amountMinor: -20000,
      displayName: 'Bike shop',
    });
    await C.post(at(`/rules/${rule.body.data.id}/apply`), {});
    const paid = (await C.get(at(`/transactions/${t.body.data.id}`))).body.data as Transaction;
    expect(paid.goalSpend).toMatchObject({ goalName: 'Bike', coveredMinor: 20000, byRule: true });
  });

  it('pays from a goal in bulk, each on its own', async () => {
    const a = await purchase(acct.visa, -1000, 'Snack');
    const b = await purchase(acct.visa, 1000, 'Snack refund');
    const r = await A.request('PATCH', url('/transactions'), {
      ids: [a, b],
      changes: { goalId: goal.trip },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toEqual({ updated: [a], refused: [{ id: b, code: 'not_editable' }] });
    expect((await txn(a)).goalSpend?.coveredMinor).toBe(1000);
    const off = await A.request('PATCH', url('/transactions'), {
      ids: [a],
      changes: { goalId: null },
    });
    expect(off.body.data.updated).toEqual([a]);
    expect((await txn(a)).goalSpend).toBeNull();
  });

  it('isn’t a contribution taken back', async () => {
    // $500 moved into Harbor Savings, and the trip's claim raised with it: Alex and Sam put it in.
    for (const [accountId, amountMinor] of [
      [acct.alexCard, -50000],
      [acct.harbor, 50000],
    ] as const) {
      await A.post(url('/transactions'), {
        accountId,
        date: today,
        amountMinor,
        displayName: 'Transfer',
      });
    }
    const harbor = claimOn(await goalOf(goal.trip), acct.harbor)!.amountMinor!;
    const raised = await A.request('PUT', url(`/goals/${goal.trip}/claims/${acct.harbor}`), {
      amountMinor: harbor + 50000,
    });
    expect(raised.status, JSON.stringify(raised.body)).toBe(200);
    const total = async () =>
      (await A.get(url(`/goals/${goal.trip}/contributions`))).body.data.totalMinor as number;
    expect(await total()).toBe(50000);
    // Spending it isn't anyone putting in less.
    const t = await purchase(acct.visa, -60000, 'Japan Airlines');
    expect((await spend(A, t, { goalId: goal.trip })).status).toBe(200);
    expect(await total()).toBe(50000);
  });
});
