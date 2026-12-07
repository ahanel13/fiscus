// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import { type Goal, planToMake } from '@fiscus/shared';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Expected growth on investment-backed goals (#140; goals and budgets G2, G12, walkthrough G18):
 * each savings goal has a yearly rate, 5% unless changed, and its percentage claims grow at it in
 * "on track" and in what a month needs to make its date. Fixed claims don't.
 */
describe('goal growth', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let A: TestClient;
  let hh = '';
  const acct = { brokerage: '', savings: '', card: '' };
  const url = (p = '') => `/api/v1/households/${hh}${p}`;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const inMonths = (n: number) => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1))
      .toISOString()
      .slice(0, 10);
  };
  const create = async (body: object): Promise<Goal> => {
    const r = await A.post(url('/goals'), body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    A = new TestClient(app);
    await A.post('/api/v1/auth/signup', {
      email: 'alex@growth.test',
      password: 'growth test Password1!',
      displayName: 'alex',
    });
    hh = (
      await A.post('/api/v1/households', {
        name: 'Riveras',
        baseCurrency: 'USD',
        timezone: 'UTC',
        financeStyle: 'hybrid',
      })
    ).body.data.id;
    const make = async (body: Record<string, unknown>) =>
      (await A.post(url('/accounts'), body)).body.data.id as string;
    acct.brokerage = await make({
      type: 'investment',
      subtype: 'brokerage',
      name: 'Brokerage',
      openingBalance: { amountMinor: 3_000_000, asOf: yesterday },
    });
    acct.savings = await make({
      type: 'depository',
      subtype: 'savings',
      name: 'Savings',
      openingBalance: { amountMinor: 3_000_000, asOf: yesterday },
    });
    acct.card = await make({
      type: 'credit',
      subtype: 'credit_card',
      name: 'Visa',
      openingBalance: { amountMinor: -50_000, asOf: yesterday },
    });
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await tdb?.stop();
  });

  it('starts at 5%, and a percentage claim needs less a month to make the date', async () => {
    const date = inMonths(23);
    const invested = await create({
      name: 'House',
      targetMinor: 1_000_000,
      targetDate: date,
      claims: [{ accountId: acct.brokerage, percentBps: 1000 }],
    });
    expect(invested.growthBps).toBe(500);
    // $3,000 grows at 5% for 24 months: $3,307.50, so $6,693 more over 24 months.
    expect(invested.toMakeDateMinor).toBe(
      planToMake(
        { progressMinor: 300_000, targetMinor: 1_000_000, growingMinor: 300_000, growthBps: 500 },
        24,
      ),
    );
    expect(invested.toMakeDateMinor).toBeLessThan(Math.ceil(700_000 / 24));
    // The same in a fixed claim doesn't grow.
    const cash = await create({
      name: 'Car',
      targetMinor: 1_000_000,
      targetDate: date,
      claims: [{ accountId: acct.savings, amountMinor: 300_000 }],
    });
    expect(cash.toMakeDateMinor).toBe(Math.ceil(700_000 / 24));
  });

  it('changes per goal, within 0–30%, and only on savings goals', async () => {
    const g = await create({
      name: 'Boat',
      targetMinor: 2_000_000,
      growthBps: 0,
      claims: [{ accountId: acct.brokerage, percentBps: 500 }],
    });
    expect(g.growthBps).toBe(0);
    const patch = (id: string, version: number, body: object) =>
      A.request('PATCH', url(`/goals/${id}`), body, { headers: { 'if-match': `"v${version}"` } });
    const r = await patch(g.id, g.version, { growthBps: 700 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.growthBps).toBe(700);
    expect((await patch(g.id, r.body.data.version, { growthBps: 3001 })).status).toBe(422);
    const debt = await A.post(url('/goals/pay-down'), { accountId: acct.card });
    expect(debt.status, JSON.stringify(debt.body)).toBe(201);
    const refused = await patch(debt.body.data.id, debt.body.data.version, { growthBps: 500 });
    expect(refused.body.code).toBe('not_saving');
  });

  it('projects with growth on the goal page', async () => {
    const g = await create({
      name: 'Sabbatical',
      targetMinor: 400_000,
      claims: [{ accountId: acct.brokerage, percentBps: 1000 }],
      growthBps: 3000,
    });
    const r = await A.get(url(`/goals/${g.id}/progress`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // $3,000 at 30% reaches $4,000 with nothing moving in: growth alone gets there.
    expect(r.body.data.pace.projectedMonth).not.toBeNull();
    expect(r.body.data.projection.at(-1).savedMinor).toBe(400_000);
  });
});
