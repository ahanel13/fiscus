// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { decodeOfx, parseOfxInvestments } from '@fiscus/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Importing a brokerage's statement (#142): activity with what it did to the cash, positions
 * matched, what was held before worked back, "Holdings updated" over the activity replaced,
 * and the same activity skipped a second time.
 */
describe('statement import', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient;
  let hid = '';
  const base = () => `/api/v1/households/${hid}`;
  const vti = { ticker: 'VTI', cusip: null, name: 'Vanguard Total Stock Market ETF', type: 'etf' };

  async function account(name: string) {
    const res = await ann.post(`${base()}/accounts`, { name, type: 'investment' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data.id as string;
  }
  const holdingsOf = async (accountId: string) => {
    const o = (await ann.get(`${base()}/investments`)).body.data;
    return Object.fromEntries(
      o.holdings.flatMap(
        (h: {
          security: { ticker: string | null; type: string };
          positions: { accountId: string; quantity: string }[];
        }) =>
          h.positions
            .filter((p) => p.accountId === accountId)
            .map((p) => [
              h.security.type === 'cash' ? 'cash' : h.security.ticker,
              Number(p.quantity),
            ]),
      ),
    );
  };
  const post = (accountId: string, body: unknown, dryRun = false) =>
    ann.post(`${base()}/accounts/${accountId}/statement${dryRun ? '?dryRun=true' : ''}`, body);
  const act = (over: Record<string, unknown>) => ({
    security: null,
    quantity: null,
    price: null,
    feesMinor: 0,
    description: '',
    ...over,
  });

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    ann = new TestClient(app);
    await ann.post('/api/v1/auth/signup', {
      email: 'ann@statement.test',
      password: 'statement test Password1!',
      displayName: 'ann',
    });
    const created = await ann.post('/api/v1/households', {
      name: 'Home',
      baseCurrency: 'USD',
      timezone: 'UTC',
    });
    hid = created.body.data.id;
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('sets holdings from positions alone, and a dry run changes nothing', async () => {
    const id = await account('Positions only');
    const body = {
      asOf: '2026-11-30',
      positions: [
        { security: vti, quantity: 10, price: 300, valueMinor: 300_000, costBasisMinor: null },
      ],
      cashMinor: 50_000,
      activity: [],
    };
    const dry = await post(id, body, true);
    expect(dry.status, JSON.stringify(dry.body)).toBe(201);
    expect(dry.body.data).toMatchObject({ dryRun: true, added: 0, from: null });
    expect(
      dry.body.data.closing.map((c: { ticker: string | null; to: string }) => [c.ticker, c.to]),
    ).toEqual(expect.arrayContaining([['VTI', '10']]));
    expect(await holdingsOf(id)).toEqual({});
    expect((await post(id, body)).status).toBe(201);
    expect(await holdingsOf(id)).toEqual({ VTI: 10, cash: 500 });
  });

  it('adds activity with its cash, keeps what came before, and skips it a second time', async () => {
    const id = await account('With activity');
    // What Update holdings said before the statement's activity starts: kept.
    const updated = await ann.request('PUT', `${base()}/accounts/${id}/holdings`, {
      date: '2026-11-15',
      positions: [{ security: { ticker: 'VTI', name: vti.name, type: 'etf' }, quantity: 5 }],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const body = {
      asOf: '2026-12-10',
      positions: [
        { security: vti, quantity: 8, price: 300, valueMinor: 240_000, costBasisMinor: null },
      ],
      cashMinor: 11_000,
      activity: [
        act({ id: 'T1', date: '2026-12-01', type: 'deposit', amountMinor: 100_000 }),
        act({
          id: 'T2',
          date: '2026-12-02',
          type: 'buy',
          security: vti,
          quantity: 3,
          price: 300,
          amountMinor: -90_000,
        }),
        act({ id: 'T3', date: '2026-12-05', type: 'dividend', security: vti, amountMinor: 1_000 }),
      ],
    };
    const res = await post(id, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({
      dryRun: false,
      from: '2026-12-01',
      to: '2026-12-05',
      added: 3,
      skipped: 0,
      replaced: 0,
      opening: [],
      closing: [],
      problems: [],
    });
    expect(await holdingsOf(id)).toEqual({ VTI: 8, cash: 110 });

    // The dividend is the market's; the deposit, and the shares first valued, are put in.
    const perf = (
      await ann.get(
        `${base()}/investments/performance?range=custom&from=2026-12-01&to=2026-12-10&accountId=${id}`,
      )
    ).body.data;
    expect(perf).toMatchObject({ marketMinor: 1_000, incomeMinor: 1_000, endValueMinor: 251_000 });

    const again = await post(id, body);
    expect(again.body.data).toMatchObject({ added: 0, skipped: 3, closing: [] });
    expect(await holdingsOf(id)).toEqual({ VTI: 8, cash: 110 });
  });

  it('works back what was held before the activity, and replaces updates inside it', async () => {
    const id = await account('Worked back');
    // An update inside what the activity covers: the activity says what happened instead.
    await ann.request('PUT', `${base()}/accounts/${id}/holdings`, {
      date: '2026-10-20',
      positions: [{ security: { ticker: 'VTI', name: vti.name, type: 'etf' }, quantity: 99 }],
    });
    const res = await post(id, {
      asOf: '2026-10-31',
      positions: [
        { security: vti, quantity: 12, price: 100, valueMinor: 120_000, costBasisMinor: null },
      ],
      cashMinor: 0,
      activity: [
        act({
          id: 'B1',
          date: '2026-10-05',
          type: 'buy',
          security: vti,
          quantity: 2,
          price: 100,
          amountMinor: -20_000,
        }),
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const opening = Object.fromEntries(
      res.body.data.opening.map((c: { ticker: string | null; name: string; to: string }) => [
        c.ticker ?? c.name,
        c.to,
      ]),
    );
    // 10 shares and the 200 that bought 2 more were there the day before.
    expect(opening).toEqual({ VTI: '10', Cash: '200' });
    expect(res.body.data).toMatchObject({ replaced: 1, closing: [] });
    expect(await holdingsOf(id)).toEqual({ VTI: 12 });
    const { rows } = await owner.query(
      `SELECT date::text, type::text, description FROM investment_transactions
       WHERE account_id = $1 AND description = 'Holdings updated' ORDER BY date, type`,
      [id],
    );
    expect(rows.map((r) => r.date)).toEqual(['2026-10-04', '2026-10-04']);
  });

  it('imports a whole QFX statement so it adds up: nothing left to match', async () => {
    const id = await account('From a QFX');
    const [statement] = parseOfxInvestments(
      decodeOfx(
        readFileSync(
          new URL(
            '../../../../packages/shared/src/imports/fixtures/brokerage.qfx',
            import.meta.url,
          ),
        ),
      ),
    ).accounts;
    const res = await post(id, {
      asOf: statement!.asOf,
      positions: statement!.positions,
      cashMinor: statement!.cashMinor,
      activity: statement!.activity,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ added: 9, problems: [], closing: [], opening: [] });
    expect(await holdingsOf(id)).toEqual({ VTI: 10.02, AAPL: 6, cash: 2502.79 });
  });

  it('refuses an account you can’t see, and positions with no day', async () => {
    expect(
      (
        await post(randomUUID(), {
          asOf: null,
          positions: null,
          cashMinor: null,
          activity: [act({ id: 'x', date: '2026-01-01', type: 'deposit', amountMinor: 1 })],
        })
      ).status,
    ).toBe(404);
    const bad = await post(await account('Bad'), {
      asOf: null,
      positions: [],
      cashMinor: 0,
      activity: [],
    });
    expect(bad.status).toBe(422);
  });
});
