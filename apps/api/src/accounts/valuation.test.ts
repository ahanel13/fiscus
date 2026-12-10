// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SetupService } from '../auth/setup.service.js';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Homes and cars valued by hand (#152, investments walkthrough I13, I15): a trend moves the value
 * between the ones set; a home's address is encrypted and owners only; the server's home value
 * provider (Server → Home values, its key never shown) gives an estimate that's only a suggestion.
 */
describe('valuations', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let admin: TestClient;
  let ben: TestClient;
  let hid = '';
  let home = '';
  const KEY = 'rentcast-secret-key-123';
  const ADDRESS = '12 Elm Street, Springfield, IL, 62701';
  const base = () => `/api/v1/households/${hid}`;
  const snapshots = async (accountId: string) =>
    (
      await owner.query(
        `SELECT as_of::text AS "asOf", balance_minor::int AS minor, source::text AS source
         FROM balance_snapshots WHERE account_id = $1 ORDER BY as_of`,
        [accountId],
      )
    ).rows;
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    await vi.waitFor(async () =>
      expect((await owner.query('SELECT 1 FROM instance_setup')).rows).toHaveLength(1),
    );
    admin = new TestClient(app);
    await admin.post('/api/v1/auth/setup', {
      email: 'admin@values.test',
      password: 'admin values Password1!',
      displayName: 'Admin',
      setupToken: await app.get(SetupService).issueToken(),
    });
    ben = new TestClient(app);
    await ben.post('/api/v1/auth/signup', {
      email: 'ben@values.test',
      password: 'ben values Password1!',
      displayName: 'Ben',
    });
    const created = await admin.post('/api/v1/households', {
      name: 'Home',
      baseCurrency: 'USD',
      timezone: 'UTC',
    });
    hid = created.body.data.id;
    const invite = await admin.post(`${base()}/invites`, {
      email: 'ben@values.test',
      role: 'member',
    });
    await ben.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    const account = await admin.post(`${base()}/accounts`, {
      name: 'The house',
      type: 'property',
      visibility: 'full',
      openingBalance: { amountMinor: 40_000_000, asOf: ago(365) },
    });
    expect(account.status, JSON.stringify(account.body)).toBe(201);
    home = account.body.data.id;
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('moves a value by its trend, from each value set to today', async () => {
    expect(
      (await admin.request('PUT', `${base()}/accounts/${home}/valuation`, { trendBps: 300 }))
        .status,
    ).toBe(204);
    const rows = await snapshots(home);
    expect(rows[0]).toEqual({ asOf: ago(365), minor: 40_000_000, source: 'manual' });
    expect(rows).toHaveLength(366);
    expect(rows.at(-1)).toEqual({ asOf: ago(0), minor: 41_200_000, source: 'computed' });
    expect((await admin.get(`${base()}/accounts/${home}`)).body.data.balance.amountMinor).toBe(
      41_200_000,
    );
    // A value set resets it: the days after it grow from there.
    await admin.request('PUT', `${base()}/accounts/${home}/balances/${ago(1)}`, {
      amountMinor: 45_000_000,
    });
    expect((await snapshots(home)).at(-1)?.minor).toBe(Math.round(45_000_000 * 1.03 ** (1 / 365)));
    // Without one, it stays as set.
    await admin.request('PUT', `${base()}/accounts/${home}/valuation`, { trendBps: null });
    expect((await snapshots(home)).at(-1)).toMatchObject({ asOf: ago(1), source: 'manual' });
  });

  it('keeps a home’s address encrypted, for its owners only', async () => {
    expect(
      (await admin.request('PUT', `${base()}/accounts/${home}/valuation`, { address: ADDRESS }))
        .status,
    ).toBe(204);
    const [row] = (
      await owner.query(`SELECT address_enc, estimate_due_at FROM accounts WHERE id = $1`, [home])
    ).rows;
    expect(row.address_enc.toString()).not.toContain('Elm');
    expect(row.estimate_due_at).not.toBeNull();
    expect((await admin.get(`${base()}/accounts/${home}/valuation`)).body.data).toMatchObject({
      address: ADDRESS,
      canEstimate: false,
    });
    expect((await ben.get(`${base()}/accounts/${home}/valuation`)).body.data.address).toBeNull();
    expect(
      (await ben.request('PUT', `${base()}/accounts/${home}/valuation`, { trendBps: 100 })).status,
    ).toBe(403);
    const log = await owner.query(
      `SELECT metadata::text AS m FROM audit_events WHERE action = 'account.valuation_set'`,
    );
    expect(log.rows.map((r) => r.m).join()).not.toContain('Elm');
  });

  it('Server → Home values keeps its key encrypted, never shown or logged', async () => {
    expect((await admin.get('/api/v1/admin/valuations')).body.data).toEqual({
      provider: null,
      keyUnreadable: false,
    });
    expect((await ben.get('/api/v1/admin/valuations')).status).toBe(403);
    const check = await admin.post(`${base()}/accounts/${home}/valuation/check`, {});
    expect(check.body.code).toBe('no_provider');
    const res = await admin.request('PUT', '/api/v1/admin/valuations', {
      provider: 'rentcast',
      apiKey: KEY,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    const stored = await owner.query(
      `SELECT value::text AS v FROM instance_settings WHERE key = 'valuations.provider'`,
    );
    expect(stored.rows[0].v).not.toContain(KEY);
    expect((await admin.get(`${base()}/accounts/${home}/valuation`)).body.data.canEstimate).toBe(
      true,
    );
  });

  it('shows an estimate as a suggestion, used only when asked', async () => {
    await owner.query(
      `UPDATE accounts SET estimate_minor = 47000000, estimate_low_minor = 44000000,
         estimate_high_minor = 50000000, estimate_provider = 'rentcast', estimate_at = now(),
         estimate_status = 'ok' WHERE id = $1`,
      [home],
    );
    const before = (await snapshots(home)).at(-1);
    const v = (await ben.get(`${base()}/accounts/${home}/valuation`)).body.data;
    expect(v.estimate).toMatchObject({ valueMinor: 47_000_000, lowMinor: 44_000_000 });
    expect((await snapshots(home)).at(-1)).toEqual(before);
    // Just checked: not again today.
    expect((await admin.post(`${base()}/accounts/${home}/valuation/check`, {})).status).toBe(429);
    expect((await ben.post(`${base()}/accounts/${home}/valuation/use-estimate`, {})).status).toBe(
      403,
    );
    expect((await admin.post(`${base()}/accounts/${home}/valuation/use-estimate`, {})).status).toBe(
      204,
    );
    expect((await snapshots(home)).at(-1)).toEqual({
      asOf: ago(0),
      minor: 47_000_000,
      source: 'manual',
    });
  });

  it('a new car loses 15% a year unless told otherwise; only a home has an address', async () => {
    const car = await admin.post(`${base()}/accounts`, {
      name: 'The car',
      type: 'vehicle',
      openingBalance: { amountMinor: 2_000_000, asOf: ago(365) },
    });
    const id = car.body.data.id;
    expect((await admin.get(`${base()}/accounts/${id}/valuation`)).body.data.trendBps).toBe(-1500);
    expect((await snapshots(id)).at(-1)).toEqual({
      asOf: ago(0),
      minor: 1_700_000,
      source: 'computed',
    });
    const res = await admin.request('PUT', `${base()}/accounts/${id}/valuation`, {
      address: ADDRESS,
    });
    expect(res.body.code).toBe('not_a_home');
  });
  describe('changing an account’s type', () => {
    const patch = async (accountId: string, body: Record<string, unknown>) => {
      const url = `${base()}/accounts/${accountId}`;
      const { version } = (await admin.get(url)).body.data;
      return admin.request('PATCH', url, body, { headers: { 'if-match': `"v${version}"` } });
    };

    it('moves a home to cash, dropping its address and estimate, and says so in its history', async () => {
      const res = await patch(home, { type: 'depository', subtype: 'savings' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ type: 'depository', subtype: 'savings' });
      const [row] = (
        await owner.query(
          `SELECT address_enc, estimate_minor, estimate_due_at FROM accounts WHERE id = $1`,
          [home],
        )
      ).rows;
      expect(row).toEqual({ address_enc: null, estimate_minor: null, estimate_due_at: null });
      const log = await owner.query(
        `SELECT metadata::text AS m FROM audit_events
         WHERE action = 'account.updated' AND target_id = $1 ORDER BY id DESC LIMIT 1`,
        [home],
      );
      expect(log.rows[0].m).toContain('type');
    });

    it('keeps an investment account with holdings an investment one', async () => {
      const made = await admin.post(`${base()}/accounts`, {
        name: 'Brokerage',
        type: 'investment',
      });
      const id = made.body.data.id;
      const held = await admin.request('PUT', `${base()}/accounts/${id}/holdings`, {
        positions: [{ security: { ticker: 'ABCD', name: 'Abcd' }, quantity: 1, price: 10 }],
      });
      expect(held.status, JSON.stringify(held.body)).toBe(200);
      const refused = await patch(id, { type: 'depository' });
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('has_holdings');
      expect((await patch(id, { type: 'crypto' })).status).toBe(200);
      expect((await patch(id, { type: 'investment' })).status).toBe(200);
    });

    it('is for owners only', async () => {
      const url = `${base()}/accounts/${home}`;
      const { version } = (await ben.get(url)).body.data;
      const res = await ben.request(
        'PATCH',
        url,
        { type: 'property' },
        { headers: { 'if-match': `"v${version}"` } },
      );
      expect(res.status).toBe(403);
    });
  });
});
