// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { FlowTotals, TransactionsExport } from '@fiscus/shared';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

/** Exporting transactions (#162, reports walkthrough R12): the list as you see it, every page. */
describe('transactions export', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let A: TestClient;
  let B: TestClient;
  let hh = '';
  const url = (p = '') => `/api/v1/households/${hh}${p}`;
  const accounts = {} as Record<'full' | 'private' | 'balance' | 'beas', string>;
  let lunch = '';

  const account = async (c: TestClient, name: string, visibility: string) =>
    (await c.post(url('/accounts'), { name, type: 'depository', visibility })).body.data
      .id as string;
  const txn = async (c: TestClient, accountId: string, amountMinor: number, name: string) => {
    const r = await c.post(url('/transactions'), {
      accountId,
      date: '2026-03-05',
      amountMinor,
      displayName: name,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data.id as string;
  };
  const exported = async (c: TestClient, query = '') => {
    const r = await c.get(url(`/transactions/export${query}`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    return r.body.data as TransactionsExport;
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@export.test`,
        password: 'export test Password1!',
        displayName: name,
      });
      return c;
    };
    A = await signup('ada');
    B = await signup('bea');
    hh = (
      await A.post('/api/v1/households', { name: 'Home', baseCurrency: 'USD', timezone: 'UTC' })
    ).body.data.id;
    const invite = await A.post(url('/invites'), { email: 'bea@export.test' });
    await B.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    accounts.full = await account(A, 'Joint view', 'full');
    accounts.private = await account(A, 'Ada private', 'private');
    accounts.balance = await account(A, 'Ada savings', 'balance_only');
    accounts.beas = await account(B, 'Bea card', 'full');
    // More than a page of them.
    for (let i = 0; i < 205; i++) await txn(A, accounts.full, -100 - i, `Coffee ${i}`);
    await txn(A, accounts.private, -999, 'Secret gift');
    await txn(A, accounts.balance, -777, 'Savings move');
    lunch = await txn(B, accounts.beas, -4_200, '=Lunch');
    for (const [path, body] of [
      ['shared', 'Birthday'],
      ['mine', 'A surprise'],
    ]) {
      const r = await B.request('PUT', url(`/transactions/${lunch}/notes/${path}`), { body });
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    }
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await tdb?.stop();
  });

  it('has every page of the list, once each', async () => {
    const { rows } = await exported(A, '?q=coffee');
    expect(rows).toHaveLength(205);
    expect(new Set(rows.map((r) => r.name)).size).toBe(205);
  });

  it('comes to what the list says for the same filters', async () => {
    const q = '?range=custom&from=2026-03-01&to=2026-03-31&flow=out&lens=all';
    const { rows, range } = await exported(A, q);
    const totals = (await A.get(url(`/transactions${q}`))).body.meta.totals as FlowTotals;
    expect(rows).toHaveLength(totals.count);
    expect(rows.reduce((s, r) => s + r.amountMinor, 0)).toBe(totals.amountMinor);
    expect(range).toMatchObject({ from: '2026-03-01', to: '2026-03-31' });
  });

  it('has only what you can see (HH-13)', async () => {
    const adas = JSON.stringify(await exported(A));
    const beas = JSON.stringify(await exported(B));
    expect(adas).toContain('Secret gift');
    for (const hidden of ['Secret gift', 'Ada private', 'Savings move', 'Ada savings']) {
      expect(beas).not.toContain(hidden);
    }
    expect(beas).toContain('Coffee 0');
  });

  it('names things, and leaves private notes out unless asked, and never anyone else’s', async () => {
    const [row] = (await exported(B, '?q=lunch')).rows;
    expect(row).toMatchObject({
      name: '=Lunch',
      account: 'Bea card',
      category: 'Uncategorized',
      people: ['bea'],
      sharedNote: 'Birthday',
      privateNote: null,
    });
    expect((await exported(B, '?q=lunch&privateNotes=true')).rows[0]!.privateNote).toBe(
      'A surprise',
    );
    expect((await exported(A, '?q=lunch&privateNotes=true')).rows[0]!.privateNote).toBeNull();
  });
});
