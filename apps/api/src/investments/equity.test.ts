// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Equity compensation (#149, investments walkthrough §4, I10, I11): a grant is its holder's,
 * seen by the household only when shared and changed only by its holder; vests follow the
 * schedule, valued at the server's close (options at their spread); a removed grant is kept.
 */
describe('equity grants', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient;
  let ben: TestClient;
  let hid = '';
  const base = () => `/api/v1/households/${hid}/equity`;
  // Granted 13 months ago on the 15th, so the cliff has passed and three years are to come.
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth() - 1, 15))
    .toISOString()
    .slice(0, 10);
  const cliff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
    .toISOString()
    .slice(0, 10);
  const grant = {
    type: 'rsu',
    company: 'Northwind',
    ticker: 'nwnd',
    shares: 4800,
    grantDate: start,
    vestStart: start,
    cliffMonths: 12,
    vestMonths: 48,
    frequency: 'monthly',
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@equity.test`,
        password: 'equity test Password1!',
        displayName: name,
      });
      return c;
    };
    ann = await signup('ann');
    ben = await signup('ben');
    const created = await ann.post('/api/v1/households', {
      name: 'Home',
      baseCurrency: 'USD',
      timezone: 'UTC',
    });
    hid = created.body.data.id;
    const invite = await ann.post(`/api/v1/households/${hid}/invites`, {
      email: 'ben@equity.test',
      role: 'member',
    });
    await ben.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    await owner.query(
      `INSERT INTO prices (symbol, as_of, close, provider, currency)
       VALUES ('NWND', '2026-12-01', 50, 'test', 'USD')`,
    );
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  let id = '';

  it('adds a grant, yours alone, vesting on its schedule at the server’s close', async () => {
    const res = await ann.post(base(), grant);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    id = res.body.data.id;
    expect(res.body.data).toMatchObject({
      yours: true,
      ticker: 'NWND',
      shared: false,
      valuedAt: { price: '50', asOf: '2026-12-01' },
    });
    // A quarter at the year's cliff, then 100 a month: vested and unvested add up to the grant.
    const g = res.body.data;
    expect(Number(g.vestedShares) + Number(g.unvestedShares)).toBe(4800);
    expect(g.vests[0]).toEqual({ date: cliff, shares: '1200' });
    expect(g.vestedMinor).toBe(Number(g.vestedShares) * 5_000);
    const o = (await ann.get(base())).body.data;
    expect(o.unvestedMinor).toBe(g.unvestedMinor);
    expect(o.upcoming.length).toBe(12);
    expect(o.upcoming[0]).toMatchObject({ grantId: id, company: 'Northwind', shares: '100' });
    // Ben doesn't see it, nor that it exists.
    expect((await ben.get(base())).body.data.grants).toEqual([]);
    expect((await ben.request('PATCH', `${base()}/${id}`, { shares: 1 })).status).toBe(404);
  });

  it('shows a shared grant to the household, read-only', async () => {
    expect((await ann.request('PATCH', `${base()}/${id}`, { shared: true })).status).toBe(200);
    const seen = (await ben.get(base())).body.data.grants;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id, yours: false });
    expect((await ben.request('PATCH', `${base()}/${id}`, { shares: 1 })).status).toBe(403);
    expect((await ben.request('DELETE', `${base()}/${id}`)).status).toBe(403);
  });

  it('values options at their spread, and refuses a cliff longer than the vesting', async () => {
    const res = await ann.post(base(), {
      ...grant,
      type: 'nso',
      shares: 100,
      strikePrice: 60,
      cliffMonths: 0,
      vestMonths: 12,
    });
    // Under water at 50 against 60: worth nothing.
    expect(res.body.data).toMatchObject({ vestedMinor: 0, unvestedMinor: 0 });
    const bad = await ann.request('PATCH', `${base()}/${res.body.data.id}`, { cliffMonths: 24 });
    expect(bad.status).toBe(422);
  });

  it('keeps a removed grant as a tombstone', async () => {
    expect((await ann.request('DELETE', `${base()}/${id}`)).status).toBe(204);
    expect((await ann.get(base())).body.data.grants.map((g: { id: string }) => g.id)).not.toContain(
      id,
    );
    const { rows } = await owner.query(
      `SELECT deleted_at IS NOT NULL AS gone FROM equity_grants WHERE id = $1`,
      [id],
    );
    expect(rows[0].gone).toBe(true);
  });
});
