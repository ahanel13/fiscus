// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Investment performance (#144, investments walkthrough §1, I2, I3, I9): the change in value split
 * into what was put in and what the market did, only for accounts with holdings entered. One
 * with only a balance (synced, or shared as a balance only) is left out, never guessed at.
 */
describe('investment performance', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient;
  let ben: TestClient;
  let hid = '';
  const ids: Record<string, string> = {};
  const base = () => `/api/v1/households/${hid}`;
  const march = 'range=custom&from=2026-03-01&to=2026-03-31';

  async function account(name: string, member: string, visibility: string, connected: boolean) {
    const id = randomUUID();
    await owner.query('BEGIN');
    let connectionId: string | null = null;
    if (connected) {
      connectionId = randomUUID();
      await owner.query(
        `INSERT INTO connections (id, household_id, provider, owner_member_id, provider_item_id, status)
         VALUES ($1, $2, 'plaid', $3, $4, 'ok')`,
        [connectionId, hid, member, `item-${connectionId}`],
      );
    }
    await owner.query(
      `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode,
         connection_id)
       VALUES ($1, $2, $3, 'investment', 'USD', $4, 'value', $5)`,
      [id, hid, name, visibility, connectionId],
    );
    await owner.query(
      `INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
       VALUES ($1, $2, $3, 10000)`,
      [id, member, hid],
    );
    await owner.query('COMMIT');
    return id;
  }
  const balance = (accountId: string, day: string, minor: number) =>
    owner.query(
      `INSERT INTO balance_snapshots (account_id, household_id, as_of, balance_minor, source)
       VALUES ($1, $2, $3, $4, 'provider')`,
      [accountId, hid, day, minor],
    );
  const transaction = (accountId: string, day: string, minor: number, categoryId: string) =>
    owner.query(
      `INSERT INTO transactions (id, household_id, account_id, amount_minor, currency,
         authorized_date, posted_date, original_description, display_name, source, category_id)
       VALUES ($1, $2, $3, $4, 'USD', $5, $5, 'Activity', 'Activity', 'provider', $6)`,
      [randomUUID(), hid, accountId, minor, day, categoryId],
    );

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@performance.test`,
        password: 'performance test Password1!',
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
    ids.ann = created.body.data.you.memberId;
    const invite = await ann.post(`${base()}/invites`, {
      email: 'ben@performance.test',
      role: 'member',
    });
    const res = await ben.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    ids.ben = res.body.data.memberId;

    const category = async (where: string) =>
      (
        await owner.query(
          `SELECT c.id FROM categories c JOIN category_groups g ON g.id = c.group_id
           WHERE c.household_id = $1 AND ${where} ORDER BY c.sort_order LIMIT 1`,
          [hid],
        )
      ).rows[0].id as string;
    const transfer = await category(`c.system_key = 'transfer'`);
    const income = await category(`g.kind = 'income'`);
    const groceries = await category(`c.name = 'Groceries'`);

    // A synced brokerage: 1,000 to start, 500 moved in on the 10th, 1,650 at the end.
    ids.synced = await account('Ann’s brokerage', ids.ann!, 'full', true);
    await balance(ids.synced, '2026-02-28', 100_000);
    await balance(ids.synced, '2026-03-10', 160_000);
    await balance(ids.synced, '2026-03-31', 165_000);
    await transaction(ids.synced, '2026-03-10', 50_000, transfer);
    await transaction(ids.synced, '2026-03-20', 2_000, income);
    // Neither moves money in nor out.
    await transaction(ids.synced, '2026-03-21', -1_000, groceries);

    // Ben's, shared with Ann as a balance only.
    ids.private = await account('Ben’s crypto', ids.ben!, 'balance_only', true);
    await balance(ids.private, '2026-02-28', 10_000);
    await balance(ids.private, '2026-03-31', 90_000);
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('counts only accounts with holdings entered: a synced one is left out', async () => {
    const res = await ann.get(`${base()}/investments/performance?${march}&accountId=${ids.synced}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      startValueMinor: 0,
      endValueMinor: 0,
      contributedMinor: 0,
      marketMinor: 0,
      timeWeighted: null,
      leftOut: { balanceOnly: 0, otherCurrency: 0, noHoldings: 1 },
    });
  });

  it('splits an account’s change by its trades, from its first trade (I3)', async () => {
    ids.manual = await account('Ann’s IRA', ids.ann!, 'full', false);
    // A balance typed in before any holdings: not counted, so it can't read as a gain.
    const typed = await ann.request('PUT', `${base()}/accounts/${ids.manual}/balances/2026-02-20`, {
      amountMinor: 500_000,
    });
    expect(typed.status, JSON.stringify(typed.body)).toBe(200);
    const buy = await ann.post(`${base()}/accounts/${ids.manual}/investment-transactions`, {
      date: '2026-03-05',
      type: 'buy',
      security: { ticker: 'PERF', name: 'Performance Inc' },
      quantity: 10,
      price: 100,
    });
    expect(buy.status, JSON.stringify(buy.body)).toBe(201);
    const priced = await ann.request(
      'PUT',
      `${base()}/securities/${buy.body.data.security.id}/price`,
      { price: '110', asOf: '2026-03-20' },
    );
    expect(priced.status).toBe(204);
    const dividend = await ann.post(`${base()}/accounts/${ids.manual}/investment-transactions`, {
      date: '2026-03-25',
      type: 'dividend',
      securityId: buy.body.data.security.id,
      amountMinor: 1_500,
    });
    expect(dividend.status).toBe(201);
    const p = (await ann.get(`${base()}/investments/performance?${march}&accountId=${ids.manual}`))
      .body.data;
    expect(p).toMatchObject({
      startValueMinor: 0,
      endValueMinor: 110_000,
      contributedMinor: 100_000,
      marketMinor: 10_000,
      incomeMinor: 1_500,
      annualized: null,
      range: { from: '2026-03-01', to: '2026-03-31' },
      leftOut: { balanceOnly: 0, otherCurrency: 0, noHoldings: 0 },
    });
    // Measured from the first trade, not the range's start: 100 on the 1,000 held since.
    expect(p.measuredFrom).toBe('2026-03-05');
    expect(p.timeWeighted).toBeCloseTo(0.1, 10);
    expect(p.moneyWeighted).toBeCloseTo(0.1, 8);
    expect(p.series[0]).toEqual({
      asOf: '2026-03-05',
      valueMinor: 100_000,
      contributedMinor: 100_000,
    });
    expect(p.series.at(-1)).toEqual({
      asOf: '2026-03-31',
      valueMinor: 110_000,
      contributedMinor: 100_000,
    });
  });

  it('adds up the accounts with holdings, and says which are left out (I9)', async () => {
    const p = (await ann.get(`${base()}/investments/performance?${march}`)).body.data;
    expect(p).toMatchObject({
      startValueMinor: 0,
      endValueMinor: 110_000,
      contributedMinor: 100_000,
      marketMinor: 10_000,
      leftOut: { balanceOnly: 1, otherCurrency: 0, noHoldings: 1 },
    });
    // A range starting after the first trade is measured as asked.
    const april = (
      await ann.get(`${base()}/investments/performance?range=custom&from=2026-04-01&to=2026-04-30`)
    ).body.data;
    expect(april.measuredFrom).toBe('2026-04-01');
    expect(april.startValueMinor).toBe(110_000);
  });

  it('realizes a sell’s gain against what its shares cost (#144)', async () => {
    const id = await account('Ann’s trading', ids.ann!, 'full', false);
    const trade = (body: Record<string, unknown>) =>
      ann.post(`${base()}/accounts/${id}/investment-transactions`, body);
    const security = { ticker: 'GAIN', name: 'Gain Co' };
    expect(
      (await trade({ date: '2026-02-02', type: 'buy', security, quantity: 10, price: 100 })).status,
    ).toBe(201);
    expect(
      (await trade({ date: '2026-03-10', type: 'sell', security, quantity: 4, price: 150 })).status,
    ).toBe(201);
    const p = (await ann.get(`${base()}/investments/performance?${march}&accountId=${id}`)).body
      .data;
    // 600 brought, less 4 shares at 100.
    expect(p).toMatchObject({ realizedMinor: 20_000, realizedUnknown: 0 });
    // Not in February: nothing was sold then.
    const feb = (
      await ann.get(
        `${base()}/investments/performance?range=custom&from=2026-02-01&to=2026-02-28&accountId=${id}`,
      )
    ).body.data;
    expect(feb.realizedMinor).toBe(0);
  });

  it('compares with a benchmark over the same days, or from its first close (#147)', async () => {
    await owner.query(
      `INSERT INTO prices (symbol, as_of, close, provider, currency) VALUES
         ('VT', '2026-03-04', 100, 'test', 'USD'), ('VT', '2026-03-31', 105, 'test', 'USD'),
         ('BND', '2026-03-20', 70, 'test', 'USD'), ('BND', '2026-03-31', 70.7, 'test', 'USD')`,
    );
    const get = async (benchmark: string) =>
      (
        await ann.get(
          `${base()}/investments/performance?${march}&accountId=${ids.manual}&benchmark=${benchmark}`,
        )
      ).body.data;
    // Measured from the 5th: VT's close on the 4th is its start.
    expect((await get('VT')).benchmark).toMatchObject({ name: 'VT', from: '2026-03-05' });
    expect((await get('VT')).benchmark.return).toBeCloseTo(0.05, 10);
    // BND's prices start on the 20th: the mix is compared from then.
    expect((await get('60_40')).benchmark).toMatchObject({ from: '2026-03-20' });
    expect((await get('SPY')).benchmark).toBeNull();
    expect(
      (await ann.get(`${base()}/investments/performance?${march}`)).body.data.benchmark,
    ).toBeNull();
  });

  it('refuses an account you can’t see', async () => {
    const res = await ann.get(
      `${base()}/investments/performance?${march}&accountId=${randomUUID()}`,
    );
    expect(res.status).toBe(404);
  });
});
