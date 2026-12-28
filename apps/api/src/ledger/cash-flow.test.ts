// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type {
  CashFlow,
  CashFlowBreakdown,
  FlowReport,
  FlowTotals,
  WeeklyRecap,
} from '@fiscus/shared';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * What counts as money in and out (reports walkthrough R3), the same in cash flow and budgets, and
 * contributions to joint accounts (R4).
 */
describe('cash flow: what counts', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let A: TestClient;
  let B: TestClient;
  let hh = '';
  let ada = '';
  let bea = '';
  let adas = '';
  let beas = '';
  let joint = '';
  const cat: Record<string, string> = {};
  const url = (p = '') => `/api/v1/households/${hh}${p}`;
  const month = new Date().toISOString().slice(0, 7);
  const day = `${month}-01`;

  const txn = async (c: TestClient, accountId: string, amountMinor: number, category?: string) => {
    const r = await c.post(url('/transactions'), {
      accountId,
      date: day,
      amountMinor,
      displayName: category ?? 'Unknown',
      ...(category ? { categoryId: cat[category] } : {}),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data.id as string;
  };
  const flow = async (c: TestClient, lens: string) => {
    const r = await c.get(url(`/cash-flow?range=this_month&granularity=month&lens=${lens}`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.data as CashFlow;
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@flow.test`,
        password: 'cash flow test Password1!',
        displayName: name,
      });
      return c;
    };
    A = await signup('ada');
    B = await signup('bea');
    hh = (
      await A.post('/api/v1/households', {
        name: 'Home',
        baseCurrency: 'USD',
        timezone: 'UTC',
        financeStyle: 'hybrid',
      })
    ).body.data.id;
    const invite = await A.post(url('/invites'), { email: 'bea@flow.test' });
    await B.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    const members = (await A.get(url('/members'))).body.data as { id: string; isYou: boolean }[];
    ada = members.find((m) => m.isYou)!.id;
    bea = members.find((m) => !m.isYou)!.id;
    for (const g of (await A.get(url('/categories'))).body.data as {
      categories: { id: string; name: string }[];
    }[]) {
      for (const c of g.categories) cat[c.name] = c.id;
    }
    const add = async (c: TestClient, body: Record<string, unknown>) =>
      (await c.post(url('/accounts'), { type: 'depository', ...body })).body.data.id as string;
    adas = await add(A, { name: 'Ada checking', visibility: 'private' });
    beas = await add(B, { name: 'Bea checking', visibility: 'private' });
    joint = await add(A, {
      name: 'Joint',
      visibility: 'full',
      owners: members.map((m) => ({ memberId: m.id })),
    });

    // Ada's own: paid, with a correction taken back; shoes, and some returned.
    await txn(A, adas, 500_000, 'Paychecks');
    await txn(A, adas, -20_000, 'Paychecks');
    await txn(A, adas, -30_000, 'Clothing');
    await txn(A, adas, 8_900, 'Clothing');
    // Nobody has said what these are: they go by their sign, by either way of being uncategorized.
    await txn(A, adas, 1_000);
    await txn(A, adas, 500, 'Uncategorized');
    await txn(A, adas, -700);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await tdb?.stop();
  });

  it('takes a refund off spending, and goes by the sign only when uncategorized (R3)', async () => {
    expect((await flow(A, 'me')).totals).toEqual({
      incomeMinor: 500_000 - 20_000 + 1_000 + 500,
      spendingMinor: 30_000 - 8_900 + 700,
      contributionsMinor: 0,
      netMinor: 459_700,
    });
  });

  it('agrees with the budget to the cent', async () => {
    const made = await A.post(url('/budgets'), { scope: 'mine', amounts: [] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const v = (await A.get(url(`/budgets/${made.body.data.id}/months/${month}`))).body.data.view;
    const { totals } = await flow(A, 'me');
    expect(v.incomeMinor).toBe(totals.incomeMinor);
    expect(v.totals.spentMinor).toBe(totals.spendingMinor);
  });

  it('shows more refunded than spent as spending below zero', async () => {
    const id = await txn(B, beas, 2_500, 'Clothing');
    expect((await flow(B, 'me')).totals).toMatchObject({ incomeMinor: 0, spendingMinor: -2_500 });
    expect((await B.request('DELETE', url(`/transactions/${id}`))).status).toBeLessThan(300);
  });

  it('gives contributions their own line under Ours and one member, and none under All (R4)', async () => {
    const move = async (c: TestClient, from: string, amount: number) => {
      const out = await txn(c, from, -amount);
      const into = await txn(c, joint, amount);
      const link = await c.post(url(`/transactions/${out}/transfer`), { transactionId: into });
      expect([200, 409], JSON.stringify(link.body)).toContain(link.status);
    };
    await move(A, adas, 260_000);
    await move(B, beas, 180_000);
    await txn(A, joint, -90_000, 'Groceries');

    const ours = {
      incomeMinor: 0,
      spendingMinor: 90_000,
      contributionsMinor: 440_000,
      netMinor: 350_000,
    };
    // Each sees who the other's money came from, though not the account it left (F1).
    for (const c of [A, B]) {
      const f = await flow(c, 'shared');
      expect(f.totals).toEqual(ours);
      expect(f.contributors).toEqual([
        { memberId: ada, amountMinor: 260_000 },
        { memberId: bea, amountMinor: 180_000 },
      ]);
      expect(f.buckets.at(-1)).toMatchObject(ours);
      expect(JSON.stringify(f)).not.toContain('checking');
    }
    expect((await flow(A, 'me')).totals).toMatchObject({
      contributionsMinor: -260_000,
      netMinor: 459_700 - 260_000,
    });
    expect((await flow(B, 'me')).totals).toMatchObject({
      contributionsMinor: -180_000,
      netMinor: -180_000,
    });
    // Bea's account is private: Ada's view of Bea's money says nothing about what left it.
    expect((await flow(A, `member:${bea}`)).totals.contributionsMinor).toBe(0);
    // It never left the household.
    expect(await flow(A, 'all')).toMatchObject({
      contributors: [],
      totals: { contributionsMinor: 0, netMinor: 459_700 - 90_000 },
    });
  });

  it('opens the transactions behind every number, adding up to it to the cent (R6)', async () => {
    const list = async (c: TestClient, query: string) => {
      const r = await c.get(url(`/transactions?range=this_month&${query}`));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body as { data: { amountMinor: number }[]; meta: { totals?: FlowTotals } };
    };
    for (const c of [A, B]) {
      for (const lens of ['me', 'shared', 'all']) {
        const { totals } = await flow(c, lens);
        const inn = (await list(c, `lens=${lens}&flow=in`)).meta.totals!;
        const out = (await list(c, `lens=${lens}&flow=out`)).meta.totals!;
        expect(inn.amountMinor).toBe(totals.incomeMinor);
        expect(0 - out.amountMinor).toBe(totals.spendingMinor);
        expect((await list(c, `lens=${lens}&flow=any`)).meta.totals!.count).toBe(
          inn.count + out.count,
        );

        const r = await c.get(url(`/cash-flow/breakdown?range=this_month&lens=${lens}`));
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        const { rows } = r.body.data as CashFlowBreakdown;
        const sum = (k: 'incomeMinor' | 'spendingMinor') => rows.reduce((s, x) => s + x[k], 0);
        expect([sum('incomeMinor'), sum('spendingMinor')]).toEqual([
          totals.incomeMinor,
          totals.spendingMinor,
        ]);
        // Each row too. Uncategorized is one row, however it came to have no category.
        expect(new Set(rows.map((x) => x.categoryId)).size).toBe(rows.length);
        for (const x of rows) {
          const of = `lens=${lens}&categories=${x.categoryId}`;
          const i = (await list(c, `${of}&flow=in`)).meta.totals!;
          const o = (await list(c, `${of}&flow=out`)).meta.totals!;
          expect([i.amountMinor, 0 - o.amountMinor, i.count + o.count], x.name).toEqual([
            x.incomeMinor,
            x.spendingMinor,
            x.transactions,
          ]);
        }
      }
    }
    // The total is the whole list's, not the page's; other lists don't carry one.
    const page = await list(A, 'lens=me&flow=any&limit=1');
    expect(page.data).toHaveLength(1);
    expect(page.meta.totals!.count).toBeGreaterThan(1);
    expect((await list(A, 'lens=me')).meta.totals).toBeUndefined();
  });

  it('reports spending and income by category, merchant, tag and person, adding up (R6, R7)', async () => {
    const tagOf = async (name: string) => {
      const r = await A.post(url('/tags'), { name, color: '#0e7490' });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.data.id as string;
    };
    const [trip, kids] = [await tagOf('Trip'), await tagOf('Kids')];
    for (const [amount, tagIds] of [
      [-4_000, [trip, kids]],
      [-1_500, [trip]],
    ] as const) {
      const r = await A.post(url('/transactions'), {
        accountId: joint,
        date: day,
        amountMinor: amount,
        displayName: 'Museum, the “Big” one',
        categoryId: cat.Entertainment,
        tagIds,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    const report = async (c: TestClient, query: string) => {
      const r = await c.get(url(`/cash-flow/report?range=this_month&granularity=month&${query}`));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data as FlowReport;
    };
    const listed = async (c: TestClient, query: string) => {
      const r = await c.get(url(`/transactions?range=this_month&${query}`));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.meta.totals as FlowTotals;
    };
    const drill = (by: string, key: string | null) =>
      by === 'category'
        ? `categories=${key}`
        : by === 'merchant'
          ? `merchant=${encodeURIComponent(key!)}`
          : by === 'tag'
            ? key
              ? `tags=${key}`
              : 'untagged=true'
            : null;
    for (const c of [A, B]) {
      for (const lens of ['me', 'shared', 'all']) {
        const { totals } = await flow(c, lens);
        for (const side of ['in', 'out'] as const) {
          const total = side === 'in' ? totals.incomeMinor : totals.spendingMinor;
          for (const by of ['category', 'merchant', 'tag', 'person']) {
            const r = await report(c, `lens=${lens}&side=${side}&by=${by}`);
            expect(r.totals.amountMinor).toBe(total);
            const sum = r.rows.reduce((s, x) => s + x.amountMinor, 0);
            // Two tags on one purchase count it twice; nothing else does.
            expect(sum, `${lens} ${side} ${by}`).toBe(total + (r.severalTags?.amountMinor ?? 0));
            for (const x of r.rows) {
              expect(x.periods.reduce((s, [, v]) => s + v, 0)).toBe(x.amountMinor);
              const how =
                drill(by, x.key) !== null
                  ? `lens=${lens}&${drill(by, x.key)}`
                  : lens === 'all'
                    ? `lens=${x.key === 'shared' ? 'shared' : `member:${x.key}`}`
                    : null;
              if (!how) continue;
              const t = await listed(c, `${how}&flow=${side}`);
              expect([t.count, Math.abs(t.amountMinor)], `${by} ${x.name}`).toEqual([
                x.transactions,
                Math.abs(x.amountMinor),
              ]);
            }
          }
        }
      }
    }
    const tagged = await report(A, 'lens=shared&side=out&by=tag');
    expect(tagged.severalTags).toEqual({ transactions: 1, amountMinor: 4_000 });
    expect(tagged.rows.find((x) => x.key === trip)!.amountMinor).toBe(5_500);
    // Narrowed: the same filters as the list, and only the tags asked for.
    const only = await report(A, `lens=all&side=out&by=tag&tags=${kids}`);
    expect(only.rows.map((x) => x.name)).toEqual(['Kids']);
    expect(only.totals.amountMinor).toBe(4_000);
    expect(
      (await report(A, `lens=all&side=out&by=merchant&categories=${cat.Entertainment}`)).rows,
    ).toMatchObject([{ name: 'Museum, the “Big” one', amountMinor: 5_500 }]);
    // Who it's for, under All: Ada's, and what's shared.
    const people = await report(A, 'lens=all&side=out&by=person');
    expect(people.rows.map((x) => x.key)).toEqual(['shared', ada]);
  });

  it('compares a report with the period before, keeping what’s gone', async () => {
    const last = new Date(`${month}-01T00:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() - 1);
    const r = await A.post(url('/transactions'), {
      accountId: adas,
      date: last.toISOString().slice(0, 10),
      amountMinor: -7_000,
      displayName: 'Dentist',
      categoryId: cat.Medical,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const q = '/cash-flow/report?range=this_month&side=out&lens=me&compare=previous_period';
    const f = (await A.get(url(q))).body.data as FlowReport;
    expect(f.totals.beforeMinor).toBe(7_000);
    expect(f.rows.find((x) => x.name === 'Medical')).toMatchObject({
      amountMinor: 0,
      beforeMinor: 7_000,
      periods: [],
    });
    expect(f.rows.find((x) => x.name === 'Clothing')).toMatchObject({ beforeMinor: 0 });
  });

  it('nets refunds in the weekly recap, whose biggest purchase is still a purchase', async () => {
    const before = (await A.get(url('/recap'))).body.data as WeeklyRecap;
    for (const [amount, category] of [
      [-12_000, 'Electronics'],
      [2_000, 'Electronics'],
      [-90_000, 'Paychecks'],
    ] as const) {
      const r = await A.post(url('/transactions'), {
        accountId: adas,
        date: before.weekStart,
        amountMinor: amount,
        displayName: `Recap ${category}`,
        categoryId: cat[category],
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    const after = (await A.get(url('/recap'))).body.data as WeeklyRecap;
    expect(after.spending.spentMinor - before.spending.spentMinor).toBe(10_000);
    // A paycheck taken back isn't something bought.
    expect(JSON.stringify(after.worthALook)).not.toContain('Recap Paychecks');
  });
});
