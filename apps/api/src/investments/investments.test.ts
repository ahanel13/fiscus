// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/accounts.service.js';
import { runImport } from '../testing/imports.js';
import { createTestApp, TestClient } from '../testing/test-app.js';
import { SymbolSearchService } from './symbol-search.service.js';
import { FieldCrypto } from '@fiscus/crypto';
import { encryptPriceKey } from '@fiscus/db';

/**
 * Investments, step 1 (#87, #142, investments walkthrough I1, I4, I5, I9): trades entered by hand
 * make a manual account's holdings and lots, first in, first out; holdings merge by security
 * across the accounts you can see; an account shared as a balance only shows its balance.
 */
describe('investments', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient;
  let ben: TestClient;
  let hid = '';
  const ids: Record<string, string> = {};
  const base = () => `/api/v1/households/${hid}`;
  const trade = (c: TestClient, accountId: string, body: Record<string, unknown>) =>
    c.post(`${base()}/accounts/${accountId}/investment-transactions`, body);

  async function account(name: string, owners: string[], visibility: string, connected = false) {
    const id = randomUUID();
    await owner.query('BEGIN');
    let connectionId: string | null = null;
    if (connected) {
      connectionId = randomUUID();
      await owner.query(
        `INSERT INTO connections (id, household_id, provider, owner_member_id, provider_item_id, status)
         VALUES ($1, $2, 'plaid', $3, $4, 'ok')`,
        [connectionId, hid, owners[0], `item-${connectionId}`],
      );
    }
    await owner.query(
      `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode,
         connection_id)
       VALUES ($1, $2, $3, 'investment', 'USD', $4, 'value', $5)`,
      [id, hid, name, visibility, connectionId],
    );
    for (const m of owners) {
      await owner.query(
        `INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
         VALUES ($1, $2, $3, $4)`,
        [id, m, hid, 10000 / owners.length],
      );
    }
    await owner.query('COMMIT');
    return id;
  }

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@invest.test`,
        password: 'invest test Password1!',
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
      email: 'ben@invest.test',
      role: 'member',
    });
    const res = await ben.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    ids.ben = res.body.data.memberId;
    ids.annBrokerage = await account('Ann’s brokerage', [ids.ann!], 'full');
    ids.annIra = await account('Ann’s IRA', [ids.ann!], 'full');
    ids.annSecret = await account('Ann’s private crypto', [ids.ann!], 'balance_only');
    ids.synced = await account('Ann’s 401(k)', [ids.ann!], 'full', true);
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('works out holdings and lots from trades, first in, first out', async () => {
    for (const body of [
      {
        date: '2026-01-02',
        type: 'buy',
        security: { ticker: 'vti', name: 'Vanguard Total' },
        quantity: 10,
        price: 200,
      },
      {
        date: '2026-02-02',
        type: 'buy',
        security: { ticker: 'VTI', name: 'Vanguard Total' },
        quantity: 10,
        price: 220,
      },
      {
        date: '2026-03-02',
        type: 'sell',
        security: { ticker: 'VTI', name: 'Vanguard Total' },
        quantity: 15,
        price: 250,
      },
    ]) {
      const res = await trade(ann, ids.annBrokerage!, body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const listed = await ann.get(`${base()}/accounts/${ids.annBrokerage}/investment-transactions`);
    expect(
      listed.body.data.map((t: { type: string; amountMinor: number }) => [t.type, t.amountMinor]),
    ).toEqual([
      ['sell', 375_000],
      ['buy', -220_000],
      ['buy', -200_000],
    ]);
    const o = (await ann.get(`${base()}/investments`)).body.data;
    const vti = o.holdings.find(
      (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
    );
    // Five left, of the second lot: $1,100 of basis, valued at the last trade's $250.
    expect(vti).toMatchObject({
      quantity: '5',
      costBasisMinor: 110_000,
      valueMinor: 125_000,
      gainMinor: 15_000,
      price: '250',
    });
  });

  it('merges a security across accounts, and says where it’s held (I1)', async () => {
    await trade(ann, ids.annIra!, {
      date: '2026-04-01',
      type: 'transfer_in',
      security: { ticker: 'VTI', name: 'Vanguard Total' },
      quantity: 2,
    });
    const o = (await ann.get(`${base()}/investments`)).body.data;
    const vti = o.holdings.find(
      (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
    );
    expect(vti.quantity).toBe('7');
    expect(vti.positions.map((p: { accountName: string }) => p.accountName).sort()).toEqual([
      'Ann’s IRA',
      'Ann’s brokerage',
    ]);
    // The IRA's shares came in with no price: the basis isn't known, so neither is the gain (I4).
    expect(vti).toMatchObject({ costBasisMinor: null, gainMinor: null });
  });

  it('classifies a holding: Fiscus’s list, then the household’s own (#145, I7)', async () => {
    const find = async () =>
      (await ann.get(`${base()}/investments`)).body.data.holdings.find(
        (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
      );
    const vti = await find();
    expect(vti.classification).toEqual({
      classes: { us_stocks: 1 },
      source: 'fiscus',
      sector: 'Diversified',
    });
    const url = `${base()}/securities/${vti.security.id}/classification`;
    expect(
      (await ann.request('PUT', url, { assetClass: 'intl_stocks', sector: 'Broad' })).status,
    ).toBe(204);
    expect((await find()).classification).toEqual({
      classes: { intl_stocks: 1 },
      source: 'household',
      sector: 'Broad',
    });
    // Ben sees the same (I7), and null goes back to Fiscus's.
    const benVti = (await ben.get(`${base()}/investments`)).body.data.holdings.find(
      (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
    );
    expect(benVti.classification.source).toBe('household');
    expect((await ann.request('PUT', url, { assetClass: null, sector: null })).status).toBe(204);
    expect((await find()).classification.source).toBe('fiscus');
    expect((await ann.request('PUT', url, { assetClass: 'gold', sector: null })).status).toBe(422);
    const accounts = (await ann.get(`${base()}/investments`)).body.data.accounts;
    expect(accounts.find((a: { id: string }) => a.id === ids.annIra).ownerIds).toEqual([ids.ann]);
  });

  it('says how each account is taxed: as set, or guessed from its name (#169)', async () => {
    const accountsOf = async () =>
      (await ann.get(`${base()}/investments`)).body.data.accounts as {
        id: string;
        taxTreatment: string;
        taxTreatmentGuessed: boolean;
      }[];
    // "Ann’s IRA" reads as a traditional IRA until it's set.
    expect((await accountsOf()).find((a) => a.id === ids.annIra)).toMatchObject({
      taxTreatment: 'traditional',
      taxTreatmentGuessed: true,
    });
    const { version } = (await ann.get(`${base()}/accounts/${ids.annIra}`)).body.data;
    const res = await ann.request(
      'PATCH',
      `${base()}/accounts/${ids.annIra}`,
      { taxTreatment: 'roth' },
      { headers: { 'if-match': `"v${version}"` } },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.taxTreatment).toBe('roth');
    expect((await accountsOf()).find((a) => a.id === ids.annIra)).toMatchObject({
      taxTreatment: 'roth',
      taxTreatmentGuessed: false,
    });
    expect(
      (
        await ann.request(
          'PATCH',
          `${base()}/accounts/${ids.annIra}`,
          { taxTreatment: 'offshore' },
          { headers: { 'if-match': `"v${version + 1}"` } },
        )
      ).status,
    ).toBe(422);
  });

  it('keeps the household’s target mix, for everyone to see (#148, I7)', async () => {
    const put = (target: unknown) => ann.request('PUT', `${base()}/investments/target`, { target });
    expect((await put({ us_stocks: 70, bonds: 20 })).status).toBe(422);
    expect((await put({ us_stocks: 60, bonds: 40, cash: 0 })).status).toBe(204);
    // Ben sees what Ann set; a 0 is left out.
    expect((await ben.get(`${base()}/investments`)).body.data.target).toEqual({
      us_stocks: 60,
      bonds: 40,
    });
    expect((await put(null)).status).toBe(204);
    expect((await ann.get(`${base()}/investments`)).body.data.target).toBeNull();
  });

  it('keeps coins as crypto, priced by hand or trade, never by a ticker’s close (#146)', async () => {
    const id = randomUUID();
    await owner.query('BEGIN');
    await owner.query(
      `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode)
       VALUES ($1, $2, 'Ann’s coins', 'crypto', 'USD', 'private', 'value')`,
      [id, hid],
    );
    await owner.query(
      `INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
       VALUES ($1, $2, $3, 10000)`,
      [id, ids.ann, hid],
    );
    await owner.query('COMMIT');
    // "BTC" is a listed fund's ticker too: its close is never a coin's price.
    await owner.query(
      `INSERT INTO prices (symbol, as_of, close, provider) VALUES ('BTC', '2026-11-30', 40, 'fake')`,
    );
    const bought = await trade(ann, id, {
      date: '2026-11-01',
      type: 'buy',
      security: { ticker: 'BTC', name: 'Bitcoin' },
      quantity: 0.5,
      price: 90_000,
    });
    expect(bought.status, JSON.stringify(bought.body)).toBe(201);
    expect(bought.body.data.security.type).toBe('crypto');
    const coin = (await ann.get(`${base()}/investments`)).body.data.holdings.find(
      (h: { security: { name: string } }) => h.security.name === 'Bitcoin',
    );
    expect(coin).toMatchObject({ price: '90000', priceSource: 'trade', valueMinor: 4_500_000 });
    expect(coin.classification.classes).toEqual({ crypto: 1 });
  });

  it('lists homes as real estate beside what’s invested, not in its total (#146)', async () => {
    const house = randomUUID();
    await owner.query('BEGIN');
    await owner.query(
      `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode)
       VALUES ($1, $2, 'House', 'property', 'USD', 'full', 'value')`,
      [house, hid],
    );
    await owner.query(
      `INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
       VALUES ($1, $2, $3, 10000)`,
      [house, ids.ann, hid],
    );
    await owner.query('COMMIT');
    await owner.query(
      `INSERT INTO balance_snapshots (account_id, household_id, as_of, balance_minor, source)
       VALUES ($1, $2, '2026-11-01', 48000000, 'manual')`,
      [house, hid],
    );
    const o = (await ann.get(`${base()}/investments`)).body.data;
    expect(o.realEstate).toEqual([
      { id: house, name: 'House', balanceMinor: 48_000_000, ownerIds: [ids.ann] },
    ]);
    expect(o.accounts.map((a: { id: string }) => a.id)).not.toContain(house);
  });

  it('shows a balance-only account’s balance, never what’s in it (I9)', async () => {
    await trade(ann, ids.annSecret!, {
      date: '2026-04-01',
      type: 'buy',
      security: { ticker: 'BTC', name: 'Bitcoin', type: 'crypto' },
      quantity: 1,
      price: 50_000,
    });
    const o = (await ben.get(`${base()}/investments`)).body.data;
    expect(o.accounts.find((a: { id: string }) => a.id === ids.annSecret)).toMatchObject({
      detail: false,
    });
    expect(
      o.holdings.map((h: { security: { ticker: string } }) => h.security.ticker),
    ).not.toContain('BTC');
    expect(
      (await ben.get(`${base()}/accounts/${ids.annSecret}/investment-transactions`)).status,
    ).toBe(404);
  });

  it('lets only owners enter trades, and only on an account with no bank connection', async () => {
    const body = {
      date: '2026-05-01',
      type: 'buy',
      security: { ticker: 'VTI', name: 'V' },
      quantity: 1,
      price: 1,
    };
    expect((await trade(ben, ids.annBrokerage!, body)).status).toBe(403);
    const synced = await trade(ann, ids.synced!, body);
    expect(synced.status).toBe(409);
    expect(synced.body.code).toBe('synced_account');
    expect(
      (await trade(ann, ids.annBrokerage!, { date: '2026-05-01', type: 'buy', quantity: 1 }))
        .status,
    ).toBe(422);
  });

  it('deleting a trade works the holding out again', async () => {
    const t = await trade(ann, ids.annBrokerage!, {
      date: '2026-06-01',
      type: 'buy',
      security: { ticker: 'VTI', name: 'V' },
      quantity: 5,
      price: 260,
    });
    const before = (await ann.get(`${base()}/investments`)).body.data.holdings.find(
      (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
    );
    expect(before.quantity).toBe('12');
    expect(
      (
        await ann.delete(
          `${base()}/accounts/${ids.annBrokerage}/investment-transactions/${t.body.data.id}`,
        )
      ).status,
    ).toBe(204);
    const after = (await ann.get(`${base()}/investments`)).body.data.holdings.find(
      (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
    );
    expect(after.quantity).toBe('7');
  });
  describe('prices (#143, I16)', () => {
    const vti = async (c: TestClient) =>
      (await c.get(`${base()}/investments`)).body.data.holdings.find(
        (h: { security: { ticker: string } }) => h.security.ticker === 'VTI',
      );

    it('values at the server’s close when it’s newer than the last trade', async () => {
      await owner.query(
        `INSERT INTO prices (symbol, as_of, close, provider) VALUES ('VTI', '2026-12-07', 300, 'fake')`,
      );
      expect(await vti(ann)).toMatchObject({
        price: '300',
        priceAsOf: '2026-12-07',
        priceSource: 'provider',
        valueMinor: 7 * 30_000,
      });
    });

    it('a price set by hand wins until it’s cleared; viewers can’t set one', async () => {
      const id = (await vti(ann)).security.id;
      expect(
        (
          await ann.request('PUT', `${base()}/securities/${id}/price`, {
            price: '250.5',
            asOf: '2026-12-01',
          })
        ).status,
      ).toBe(204);
      expect(await vti(ann)).toMatchObject({ price: '250.5', priceSource: 'manual' });
      expect((await ann.delete(`${base()}/securities/${id}/price`)).status).toBe(204);
      expect(await vti(ann)).toMatchObject({ priceSource: 'provider' });
    });
  });
  describe('net worth follows holdings (#142)', () => {
    const snapshots = async (accountId: string) =>
      (
        await owner.query(
          `SELECT as_of::text AS "asOf", balance_minor::int AS "minor", source::text AS source
           FROM balance_snapshots WHERE account_id = $1 ORDER BY as_of`,
          [accountId],
        )
      ).rows;
    const netWorth = async () => (await ann.get(`${base()}/net-worth`)).body.data.netWorthMinor;

    it('values an account entered by hand from its holdings, from its first trade on', async () => {
      const id = await account('Ann’s taxable', [ids.ann!], 'full');
      for (const [day, minor] of [
        ['2026-10-01', 500_000],
        ['2026-11-10', 700_000],
      ] as const) {
        const res = await ann.request('PUT', `${base()}/accounts/${id}/balances/${day}`, {
          amountMinor: minor,
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      }
      const before = await netWorth();
      expect(
        (
          await trade(ann, id, {
            date: '2026-11-01',
            type: 'buy',
            security: { ticker: 'ABCD', name: 'Abcd Inc' },
            quantity: 10,
            price: 100,
          })
        ).status,
      ).toBe(201);
      const rows = await snapshots(id);
      // The balance entered before the first trade stays; the one after is replaced.
      expect(rows[0]).toEqual({ asOf: '2026-10-01', minor: 500_000, source: 'manual' });
      expect(rows[1]).toEqual({ asOf: '2026-11-01', minor: 100_000, source: 'holdings' });
      expect(rows.filter((r) => r.source === 'manual')).toHaveLength(1);
      expect(rows.at(-1)).toMatchObject({ minor: 100_000, source: 'holdings' });
      expect((await ann.get(`${base()}/accounts/${id}`)).body.data.balance.amountMinor).toBe(
        100_000,
      );
      expect(await netWorth()).toBe(before - 600_000);
      ids.taxable = id;
    });

    it('moves with a price set by hand, and with a newer close', async () => {
      const id = ids.taxable!;
      const security = (await ann.get(`${base()}/investments`)).body.data.holdings.find(
        (h: { security: { ticker: string } }) => h.security.ticker === 'ABCD',
      ).security.id;
      await owner.query(
        `INSERT INTO prices (symbol, as_of, close, provider) VALUES ('ABCD', '2026-11-05', 110, 'fake')`,
      );
      expect(
        (
          await ann.request('PUT', `${base()}/securities/${security}/price`, {
            price: '150',
            asOf: '2026-11-20',
          })
        ).status,
      ).toBe(204);
      const rows = await snapshots(id);
      expect(rows.find((r) => r.asOf === '2026-11-05')).toEqual({
        asOf: '2026-11-05',
        minor: 110_000,
        source: 'holdings',
      });
      expect(rows.find((r) => r.asOf === '2026-11-20')?.minor).toBe(150_000);
      expect(rows.at(-1)?.minor).toBe(150_000);
      // Clearing it goes back to the server's close; running again changes nothing more.
      expect((await ann.delete(`${base()}/securities/${security}/price`)).status).toBe(204);
      expect((await snapshots(id)).at(-1)?.minor).toBe(110_000);
    });

    it('refuses a balance set by hand on it', async () => {
      const res = await ann.request(
        'PUT',
        `${base()}/accounts/${ids.taxable}/balances/2026-12-01`,
        {
          amountMinor: 1,
        },
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('valued_by_holdings');
    });

    const abcd = async () =>
      (await ann.get(`${base()}/investments`)).body.data.holdings.find(
        (h: { security: { ticker: string } }) => h.security.ticker === 'ABCD',
      );
    /** Revalues it now: clearing a price nobody set changes nothing else. */
    const revalue = async () =>
      expect(
        (await ann.delete(`${base()}/securities/${(await abcd()).security.id}/price`)).status,
      ).toBe(204);

    it('takes balances before its first trade, and says which day it’s valued from (#581, #584)', async () => {
      const id = ids.taxable!;
      expect((await ann.get(`${base()}/accounts/${id}`)).body.data.holdingsValuedFrom).toBe(
        '2026-11-01',
      );
      expect((await ann.get(`${base()}/accounts/${ids.synced}`)).body.data.holdingsValuedFrom).toBe(
        null,
      );
      try {
        const before = await ann.request('PUT', `${base()}/accounts/${id}/balances/2026-09-15`, {
          amountMinor: 400_000,
        });
        expect(before.status, JSON.stringify(before.body)).toBe(200);
        expect((await snapshots(id)).find((r) => r.asOf === '2026-09-15')).toEqual({
          asOf: '2026-09-15',
          minor: 400_000,
          source: 'manual',
        });
        const onIt = await ann.request('PUT', `${base()}/accounts/${id}/balances/2026-11-01`, {
          amountMinor: 1,
        });
        expect(onIt.status).toBe(409);
        expect(onIt.body.code).toBe('valued_by_holdings');
        // A balance history (the MCP's) too: only days before it.
        const { rows } = await owner.query(
          'SELECT user_id AS "userId" FROM household_members WHERE id = $1',
          [ids.ann],
        );
        const ctx = {
          householdId: hid,
          memberId: ids.ann!,
          role: 'owner' as const,
          userId: rows[0].userId,
        };
        const history = app.get(AccountsService);
        await expect(
          history.setBalances(ctx, id, [
            { asOf: '2026-09-10', amountMinor: 1 },
            { asOf: '2026-11-02', amountMinor: 2 },
          ]),
        ).rejects.toMatchObject({ code: 'valued_by_holdings' });
        expect(
          await history.setBalances(ctx, id, [{ asOf: '2026-09-10', amountMinor: 1 }], true),
        ).toMatchObject({ dryRun: true, written: 1 });
      } finally {
        await owner.query(
          `DELETE FROM balance_snapshots WHERE account_id = $1 AND as_of = '2026-09-15'`,
          [id],
        );
      }
    });

    it('imports balances only before its first trade (#583)', async () => {
      const id = ids.taxable!;
      const r = await runImport(ann, base(), {
        format: 'monarch',
        filename: 'Balances.csv',
        accounts: [{ key: 'Taxable', accountId: id }],
        balances: [
          { account: 'Taxable', date: '2026-09-20', balanceMinor: 450_000 },
          { account: 'Taxable', date: '2026-11-15', balanceMinor: 900_000 },
        ],
      });
      expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
      // The preview counts what it will store.
      expect(r.preview.accounts[0]!.balances).toBe(1);
      const rows = await snapshots(id);
      expect(rows.find((x) => x.asOf === '2026-09-20')).toEqual({
        asOf: '2026-09-20',
        minor: 450_000,
        source: 'manual',
      });
      expect(rows.find((x) => x.asOf === '2026-11-15')).toBeUndefined();
      expect(rows.filter((x) => x.asOf >= '2026-11-01').every((x) => x.source === 'holdings')).toBe(
        true,
      );
      expect((await ann.post(`${base()}/import-runs/${r.run!.runId}/revert`)).status).toBe(204);
      expect((await snapshots(id)).find((x) => x.asOf === '2026-09-20')).toBeUndefined();
    });

    it('leaves the days from its first trade to the revalue in transactions mode (#582)', async () => {
      const id = ids.taxable!;
      await owner.query(`UPDATE accounts SET balance_mode = 'transactions' WHERE id = $1`, [id]);
      try {
        const res = await ann.post(`${base()}/transactions`, {
          accountId: id,
          amountMinor: 25_000,
          date: '2026-11-15',
          displayName: 'Deposit',
        });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        const rows = await snapshots(id);
        expect(rows.filter((r) => r.asOf >= '2026-11-01' && r.source !== 'holdings')).toEqual([]);
        await revalue();
        expect(await snapshots(id)).toEqual(rows);
      } finally {
        await owner.query(`DELETE FROM transactions WHERE account_id = $1`, [id]);
        await owner.query(
          `DELETE FROM balance_snapshots WHERE account_id = $1 AND source = 'computed'`,
          [id],
        );
        await owner.query(`UPDATE accounts SET balance_mode = 'value' WHERE id = $1`, [id]);
      }
    });

    it('ignores a close quoted in another currency (#586)', async () => {
      const id = ids.taxable!;
      await owner.query(
        `INSERT INTO prices (symbol, as_of, close, currency, provider)
         VALUES ('ABCD', '2026-11-25', 999, 'CAD', 'fake')`,
      );
      try {
        await revalue();
        expect((await snapshots(id)).at(-1)?.minor).toBe(110_000);
        expect(await abcd()).toMatchObject({ price: '110', priceAsOf: '2026-11-05' });
      } finally {
        await owner.query(`DELETE FROM prices WHERE symbol = 'ABCD' AND currency = 'CAD'`);
      }
    });

    it('dates a price set by hand with the household’s today, not UTC’s (#580)', async () => {
      const id = ids.taxable!;
      const security = (await abcd()).security.id;
      // A zone whose today isn't UTC's right now: 14 hours ahead from 10:00 UTC, else 11 behind,
      // where the old UTC date was tomorrow's and the balance didn't move until then.
      const zone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
      await owner.query(`UPDATE households SET timezone = $2 WHERE id = $1`, [hid, zone]);
      try {
        expect(
          (await ann.request('PUT', `${base()}/securities/${security}/price`, { price: '150' }))
            .status,
        ).toBe(204);
        const { rows } = await owner.query(
          `SELECT manual_price_as_of::text AS "asOf", (now() AT TIME ZONE $2)::date::text AS today,
                  (now() AT TIME ZONE 'UTC')::date::text AS utc
           FROM securities WHERE id = $1`,
          [security, zone],
        );
        expect(rows[0].today).not.toBe(rows[0].utc);
        expect(rows[0].asOf).toBe(rows[0].today);
        expect((await snapshots(id)).at(-1)).toEqual({
          asOf: rows[0].today,
          minor: 150_000,
          source: 'holdings',
        });
      } finally {
        await owner.query(`UPDATE households SET timezone = 'UTC' WHERE id = $1`, [hid]);
        await revalue();
      }
      expect((await snapshots(id)).at(-1)?.minor).toBe(110_000);
    });

    it('isn’t valued from a trade still to come (#585)', async () => {
      const id = await account('Ann’s new brokerage', [ids.ann!], 'full');
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const res = await trade(ann, id, {
        date: tomorrow,
        type: 'buy',
        security: { ticker: 'ABCD', name: 'Abcd Inc' },
        quantity: 1,
        price: 100,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect((await ann.get(`${base()}/accounts/${id}`)).body.data.holdingsValuedFrom).toBe(null);
      expect(await snapshots(id)).toEqual([]);
      const today = new Date().toISOString().slice(0, 10);
      expect(
        (await ann.request('PUT', `${base()}/accounts/${id}/balances/${today}`, { amountMinor: 5 }))
          .status,
      ).toBe(200);
    });

    it('keeps the bank’s balances once an account that synced is disconnected (#587)', async () => {
      const id = await account('Ann’s linked brokerage', [ids.ann!], 'full');
      expect(
        (
          await trade(ann, id, {
            date: '2026-11-03',
            type: 'buy',
            security: { ticker: 'ABCD', name: 'Abcd Inc' },
            quantity: 2,
            price: 100,
          })
        ).status,
      ).toBe(201);
      // As linking leaves it (its days from holdings kept as entered ones), with a balance the bank
      // reported; then disconnected.
      await owner.query(
        `UPDATE balance_snapshots SET source = 'manual' WHERE account_id = $1 AND source = 'holdings'`,
        [id],
      );
      await owner.query(
        `INSERT INTO balance_snapshots (account_id, household_id, as_of, balance_minor, source)
         VALUES ($1, $2, '2026-11-20', 777000, 'provider')
         ON CONFLICT (account_id, as_of) DO UPDATE SET balance_minor = 777000, source = 'provider'`,
        [id, hid],
      );
      const before = await snapshots(id);
      await revalue();
      expect(await snapshots(id)).toEqual(before);
      expect(before.find((r) => r.asOf === '2026-11-20')).toEqual({
        asOf: '2026-11-20',
        minor: 777_000,
        source: 'provider',
      });
      expect((await ann.get(`${base()}/accounts/${id}`)).body.data.holdingsValuedFrom).toBe(null);
    });

    it('drops its balances from holdings when the last trade of a closed account goes (#585)', async () => {
      const id = await account('Ann’s old brokerage', [ids.ann!], 'full');
      expect(
        (
          await trade(ann, id, {
            date: '2026-11-02',
            type: 'buy',
            security: { ticker: 'ABCD', name: 'Abcd Inc' },
            quantity: 1,
            price: 100,
          })
        ).status,
      ).toBe(201);
      expect((await ann.post(`${base()}/accounts/${id}/close`)).status).toBe(204);
      // Valued through the day it closed, and balances are still refused from its first trade.
      expect((await snapshots(id)).some((r) => r.source === 'holdings')).toBe(true);
      expect(
        (
          await ann.request('PUT', `${base()}/accounts/${id}/balances/2026-11-03`, {
            amountMinor: 1,
          })
        ).status,
      ).toBe(409);
      const [t] = (await ann.get(`${base()}/accounts/${id}/investment-transactions`)).body.data;
      expect(
        (await ann.delete(`${base()}/accounts/${id}/investment-transactions/${t.id}`)).status,
      ).toBe(204);
      expect(await snapshots(id)).toEqual([]);
    });

    it('goes back to the balances entered when its last trade is deleted', async () => {
      const id = ids.taxable!;
      const [t] = (await ann.get(`${base()}/accounts/${id}/investment-transactions`)).body.data;
      expect(
        (await ann.delete(`${base()}/accounts/${id}/investment-transactions/${t.id}`)).status,
      ).toBe(204);
      expect(await snapshots(id)).toEqual([
        { asOf: '2026-10-01', minor: 500_000, source: 'manual' },
      ]);
    });
  });
  describe('update holdings (#142)', () => {
    const update = (c: TestClient, accountId: string, body: Record<string, unknown>) =>
      c.request('PUT', `${base()}/accounts/${accountId}/holdings`, body);
    const positions = async (accountId: string) =>
      Object.fromEntries(
        (await ann.get(`${base()}/investments`)).body.data.holdings.flatMap(
          (h: {
            security: { ticker: string | null; name: string };
            positions: { accountId: string; quantity: string; valueMinor: number | null }[];
          }) =>
            h.positions
              .filter((p) => p.accountId === accountId)
              .map((p) => [h.security.ticker ?? h.security.name, [p.quantity, p.valueMinor]]),
        ),
      );
    const balance = async (accountId: string) =>
      (await ann.get(`${base()}/accounts/${accountId}`)).body.data.balance?.amountMinor;

    it('records what an account holds now, cash at face value', async () => {
      const id = await account('Ann’s 401(k)', [ids.ann!], 'full');
      ids.k401 = id;
      const res = await update(ann, id, {
        positions: [
          { security: { name: 'Target Retirement 2055 Trust' }, quantity: 812.5, price: 61.2 },
          { security: { ticker: 'FXAIX', name: 'Fidelity 500 Index' }, quantity: 40 },
        ],
        cashMinor: 123_456,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ transfers: 3 });
      // The trust at the statement's unit price; FXAIX has no price yet, so it isn't counted.
      expect(await positions(id)).toEqual({
        'Target Retirement 2055 Trust': ['812.5', 4_972_500],
        FXAIX: ['40', null],
        Cash: ['1234.56', 123_456],
      });
      expect(await balance(id)).toBe(4_972_500 + 123_456);
    });

    it('records only the differences; 0 removes one, and what’s left out is unchanged', async () => {
      const id = ids.k401!;
      const o = (await ann.get(`${base()}/investments`)).body.data;
      const fxaix = o.holdings.find(
        (h: { security: { ticker: string } }) => h.security.ticker === 'FXAIX',
      ).security.id;
      const res = await update(ann, id, {
        positions: [{ securityId: fxaix, quantity: 0 }],
        cashMinor: 100_000,
      });
      expect(res.body.data).toMatchObject({ transfers: 2 });
      expect(await positions(id)).toEqual({
        'Target Retirement 2055 Trust': ['812.5', 4_972_500],
        Cash: ['1000', 100_000],
      });
      // The same again changes nothing.
      expect((await update(ann, id, { cashMinor: 100_000 })).body.data).toMatchObject({
        transfers: 0,
      });
      const listed = (await ann.get(`${base()}/accounts/${id}/investment-transactions`)).body.data;
      expect(listed.filter((t: { type: string }) => t.type === 'transfer_out')).toHaveLength(2);
    });

    it('a day in the past changes that day, not what a later update said', async () => {
      const id = await account('Ann’s backdated', [ids.ann!], 'full');
      expect((await update(ann, id, { date: '2026-11-01', cashMinor: 100_000 })).status).toBe(200);
      expect((await update(ann, id, { date: '2026-10-01', cashMinor: 50_000 })).status).toBe(200);
      expect((await update(ann, id, { date: '2026-09-01', cashMinor: 20_000 })).status).toBe(200);
      expect(await positions(id)).toEqual({ Cash: ['1000', 100_000] });
      const days = (
        await owner.query(
          `SELECT as_of::text AS d, balance_minor::int AS v FROM balance_snapshots
           WHERE account_id = $1 AND source = 'holdings' AND as_of <= '2026-11-01' ORDER BY as_of`,
          [id],
        )
      ).rows;
      expect(days).toEqual([
        { d: '2026-09-01', v: 20_000 },
        { d: '2026-10-01', v: 50_000 },
        { d: '2026-11-01', v: 100_000 },
      ]);
    });

    it('knows a fund with no ticker by its name', async () => {
      const id = await account('Ann’s pension', [ids.ann!], 'full');
      const trust = { security: { name: 'Stable Value Trust' }, quantity: 10, price: 1 };
      expect((await update(ann, id, { positions: [trust] })).body.data).toMatchObject({
        transfers: 1,
      });
      const again = await update(ann, id, {
        positions: [{ ...trust, security: { name: ' stable value trust ' } }],
      });
      expect(again.body.data).toMatchObject({ transfers: 0 });
      const n = await owner.query(
        `SELECT count(*)::int AS n FROM securities WHERE lower(name) = 'stable value trust'`,
      );
      expect(n.rows[0].n).toBe(1);
    });

    it('is the owners’, on an account with no bank connection, never a future day', async () => {
      expect((await update(ben, ids.k401!, { cashMinor: 1 })).status).toBe(403);
      expect((await update(ann, ids.synced!, { cashMinor: 1 })).body.code).toBe('synced_account');
      expect((await update(ann, ids.k401!, { date: '2999-01-01', cashMinor: 1 })).status).toBe(422);
      expect((await update(ann, ids.k401!, { positions: [] })).status).toBe(422);
    });
  });
  describe('ticker search (#142)', () => {
    const search = async (q: string) =>
      (await ann.get(`${base()}/securities/search?q=${encodeURIComponent(q)}`)).body.data as {
        ticker: string;
        name: string;
        type: string;
        source: string;
        securityId: string | null;
      }[];

    beforeAll(async () => {
      await owner.query(
        `INSERT INTO symbol_directory (symbol, name, kind, source) VALUES
           ('VOO', 'Vanguard S&P 500 ETF', 'etf', 'nasdaq'),
           ('VTV', 'Vanguard Value ETF', 'etf', 'nasdaq'),
           ('VTI', 'Vanguard Total Stock Market ETF', 'etf', 'nasdaq'),
           ('AAPL', 'Apple Inc. - Common Stock', 'stock', 'nasdaq')`,
      );
    });

    it('suggests your own securities first, then the directory, by ticker or name', async () => {
      const vt = await search('vt');
      expect(vt[0]).toMatchObject({ ticker: 'VTI', source: 'household' });
      expect(vt[0]!.securityId).not.toBeNull();
      expect(vt.map((s) => s.ticker)).toContain('VTV');
      expect(vt.filter((s) => s.ticker === 'VTI')).toHaveLength(1);
      expect(await search('apple')).toEqual([
        {
          ticker: 'AAPL',
          name: 'Apple Inc. - Common Stock',
          type: 'stock',
          securityId: null,
          source: 'directory',
        },
      ]);
      // LIKE's wildcards are only text.
      expect(await search('%')).toEqual([]);
    });

    it('asks Finnhub when the rest is thin, and keeps what it found', async () => {
      const symbols = app.get(SymbolSearchService);
      const asked: string[] = [];
      symbols.fetchImpl = (async (url: string, init?: RequestInit) => {
        asked.push(String(url));
        expect(new Headers(init?.headers).get('X-Finnhub-Token')).toBe('finnhub-test-key-1');
        return new Response(
          JSON.stringify({
            count: 2,
            result: [
              {
                symbol: 'FSKAX',
                description: 'Fidelity Total Market Index Fund',
                type: 'Mutual Fund',
              },
              { symbol: 'FSKAX.MX', description: 'elsewhere', type: 'Common Stock' },
            ],
          }),
        );
      }) as typeof fetch;
      // No key yet: nothing asked.
      expect(await search('fska')).toEqual([]);
      expect(asked).toHaveLength(0);
      const value = {
        provider: 'finnhub',
        apiKeyEnc: encryptPriceKey(app.get(FieldCrypto), 'finnhub-test-key-1'),
      };
      await owner.query(
        `INSERT INTO instance_settings (key, value) VALUES ('prices.provider', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify(value)],
      );
      expect(await search('fska')).toEqual([
        {
          ticker: 'FSKAX',
          name: 'Fidelity Total Market Index Fund',
          type: 'mutual_fund',
          securityId: null,
          source: 'finnhub',
        },
      ]);
      expect(asked[0]).toContain('/search?q=fska&exchange=US');
      const kept = await owner.query(
        `SELECT kind, source FROM symbol_directory WHERE symbol = 'FSKAX'`,
      );
      expect(kept.rows).toEqual([{ kind: 'fund', source: 'finnhub' }]);
      // Plenty locally: Finnhub isn't asked.
      await search('v');
      expect(asked).toHaveLength(1);
    });

    it('the directory is the worker’s and Finnhub’s through their functions only', async () => {
      const app2 = new pg.Client({ connectionString: tdb.appUrl });
      await app2.connect();
      try {
        await expect(
          app2.query(
            `INSERT INTO symbol_directory (symbol, name, kind, source) VALUES ('X', 'X', 'stock', 'nasdaq')`,
          ),
        ).rejects.toThrow(/permission denied/);
        await expect(app2.query(`SELECT fiscus_record_symbols('[]'::jsonb)`)).rejects.toThrow(
          /worker/,
        );
      } finally {
        await app2.end();
      }
    });
  });
});
