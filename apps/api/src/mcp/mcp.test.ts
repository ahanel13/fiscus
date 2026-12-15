// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

const PASSWORD = 'mcp tokens Password1!';

/**
 * Access tokens (#26, TOK-01–03) and the MCP endpoint (#204, #208; assistant walkthrough A1–A7):
 * a token works in one household as its member, the tools see what that member sees, and a
 * revoked, expired or missing token gets nothing.
 */
describe('MCP', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient; // owner
  let ben: TestClient; // member
  let vic: TestClient; // viewer
  let hid: string;
  const ids: Record<string, string> = {};
  const tokens = (path = '') => `/api/v1/households/${hid}/access-tokens${path}`;

  async function user(name: string) {
    const c = new TestClient(app);
    const res = await c.post('/api/v1/auth/signup', {
      email: `${name}@mcp.test`,
      password: PASSWORD,
      displayName: name[0]!.toUpperCase() + name.slice(1),
    });
    expect(res.status).toBe(201);
    return c;
  }

  /** A JSON-RPC call to the MCP endpoint, with a bearer token. */
  let rpcId = 0;
  async function mcp(token: string | null, method: string, params: Record<string, unknown> = {}) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      payload: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  }
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const res = await mcp(token, 'tools/call', { name, arguments: args });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = res.body.result as { isError?: boolean; content: { text: string }[] };
    const text = result.content[0]!.text;
    return {
      isError: !!result.isError,
      data: (result.isError ? text : JSON.parse(text)) as unknown,
    };
  };

  async function account(name: string, owners: string[], visibility = 'full') {
    const id = randomUUID();
    await owner.query('BEGIN');
    await owner.query(
      `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode)
       VALUES ($1, $2, $3, 'depository', 'USD', $4, 'transactions')`,
      [id, hid, name, visibility],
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
    [ann, ben, vic] = await Promise.all([user('ann'), user('ben'), user('vic')]);
    const created = await ann.post('/api/v1/households', {
      name: 'Home',
      baseCurrency: 'USD',
      timezone: 'America/Denver',
      weekStart: 0,
    });
    hid = created.body.data.id;
    ids.ann = created.body.data.you.memberId;
    for (const [c, name, role] of [
      [ben, 'ben', 'member'],
      [vic, 'vic', 'viewer'],
    ] as const) {
      const inv = await ann.post(`/api/v1/households/${hid}/invites`, {
        email: `${name}@mcp.test`,
        role,
      });
      const token = new URLSearchParams(new URL(inv.body.data.url).hash.slice(1)).get('token');
      const res = await c.post('/api/v1/invites/accept', { token });
      ids[name] = res.body.data.memberId;
    }
    ids.joint = await account('Joint', [ids.ann!, ids.ben!]);
    ids.annPrivate = await account('Ann’s private', [ids.ann!], 'private');
    const groceries = await owner.query(
      `SELECT id FROM categories WHERE household_id = $1 AND name = 'Groceries'`,
      [hid],
    );
    ids.groceries = groceries.rows[0].id;
    for (const [account, amount, name, date] of [
      [ids.joint, -4250, 'Fresh Market', '2026-11-10'],
      [ids.joint, -1899, 'Fresh Market', '2026-11-20'],
      [ids.annPrivate, -9900, 'Secret shop', '2026-11-15'],
    ] as const) {
      await owner.query(
        `INSERT INTO transactions (id, household_id, account_id, amount_minor, currency,
           authorized_date, original_description, display_name, source, category_id)
         VALUES ($1, $2, $3, $4, 'USD', $5, $6, $6, 'manual', $7)`,
        [randomUUID(), hid, account, amount, date, name, ids.groceries],
      );
    }
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('[TOK-01/MEM] makes a token shown once, lists it, and never shows it again', async () => {
    const res = await ben.post(tokens(), { name: 'Laptop', scope: 'write', expiresInDays: 30 });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const made = res.body.data;
    expect(made.token).toMatch(/^fsc_[A-Za-z0-9_-]{43}$/);
    expect(made).toMatchObject({ name: 'Laptop', scope: 'write', prefix: made.token.slice(0, 8) });
    ids.benToken = made.token;
    ids.benTokenId = made.id;
    const list = await ben.get(tokens());
    expect(list.body.data).toEqual([
      expect.objectContaining({ id: made.id, mine: true, lastUsedAt: null }),
    ]);
    expect(JSON.stringify(list.body)).not.toContain(made.token);
  });

  it('[TOK-01/VIEW] lets a viewer make read tokens only', async () => {
    const write = await vic.post(tokens(), { name: 'Phone', scope: 'write' });
    expect(write.status).toBe(403);
    const read = await vic.post(tokens(), { name: 'Phone', scope: 'read', expiresInDays: null });
    expect(read.status).toBe(201);
    expect(read.body.data.expiresAt).toBeNull();
    ids.vicToken = read.body.data.token;
    ids.vicTokenId = read.body.data.id;
  });

  it('[TOK-01/OWN] [TOK-02/OWN] [TOK-02/MEM] [TOK-02/VIEW] shows an owner every member’s tokens; nobody else', async () => {
    const own = await ann.post(tokens(), { name: 'Desktop', scope: 'read' });
    ids.annToken = own.body.data.token;
    const list = (await ann.get(tokens())).body.data as { memberId: string; mine: boolean }[];
    expect(list.map((t) => t.memberId).sort()).toEqual([ids.ann, ids.ben, ids.vic].sort());
    expect(JSON.stringify(list)).not.toMatch(/fsc_[A-Za-z0-9_-]{43}/);
    // Ben sees only his own; and can't revoke Vic's.
    expect((await ben.get(tokens())).body.data).toHaveLength(1);
    expect((await ben.delete(tokens(`/${ids.vicTokenId}`))).status).toBe(404);
    expect((await vic.get(tokens())).body.data).toHaveLength(1);
    expect((await vic.delete(tokens(`/${ids.benTokenId}`))).status).toBe(404);
  });

  it('[TOK-03/OWN] [TOK-03/MEM] [TOK-03/VIEW] refuses a missing or wrong token; a token is no session', async () => {
    const none = await mcp(null, 'tools/list');
    expect(none.status).toBe(401);
    expect(none.body.code).toBe('unauthenticated');
    const wrong = await mcp(`fsc_${'x'.repeat(43)}`, 'tools/list');
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('invalid_token');
    // A token is no session: it reaches neither the rest of the api nor its admin endpoints.
    for (const token of [ids.annToken, ids.benToken, ids.vicToken]) {
      for (const url of [`/api/v1/households/${hid}/accounts`, '/api/v1/admin/settings']) {
        const rest = await app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(rest.statusCode, url).toBe(401);
      }
    }
  });

  it('lists the read tools, with Monarch’s names, and the server’s instructions', async () => {
    const init = await mcp(ids.benToken!, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.status, JSON.stringify(init.body)).toBe(200);
    expect(init.body.result.instructions).toMatch(/take its id, never its name/);
    const list = await mcp(ids.benToken!, 'tools/list');
    const names = (list.body.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'GetAccounts',
        'GetTransactions',
        'GetCategories',
        'GetBudget',
        'GetSpendingByCategory',
        'GetCashFlow',
        'GetNetWorthHistory',
        'GetGoals',
        'GetRecurring',
        'ListRules',
        'PreviewRule',
      ]),
    );
  });

  it('[ACC-02/MEM] answers as the token’s member: Ann’s private account isn’t Ben’s to see', async () => {
    const accounts = (await call(ids.benToken!, 'GetAccounts')).data as { name: string }[];
    expect(accounts.map((a) => a.name)).toEqual(['Joint']);
    const txns = (
      await call(ids.benToken!, 'GetTransactions', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      })
    ).data as { transactions: { amount: number; displayName: string }[] };
    expect(txns.transactions.map((t) => [t.displayName, t.amount])).toEqual([
      ['Fresh Market', -18.99],
      ['Fresh Market', -42.5],
    ]);
    // Ann sees her own too.
    const annTxns = (
      await call(ids.annToken!, 'GetTransactions', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        minAmount: -50,
      })
    ).data as { transactions: { displayName: string }[] };
    expect(annTxns.transactions.map((t) => t.displayName)).toEqual([
      'Fresh Market',
      'Fresh Market',
    ]);
  });

  it('sums spending by category in currency units', async () => {
    const { data } = await call(ids.benToken!, 'GetSpendingByCategory', {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    });
    expect(data).toMatchObject({
      currency: 'USD',
      rows: [{ name: 'Groceries', spending: 61.49, income: 0, transactions: 2 }],
    });
  });

  it('turns a refusal into a tool error, not a failed request', async () => {
    const res = await call(ids.benToken!, 'GetAccountDetails', { accountId: ids.annPrivate });
    expect(res).toEqual({ isError: true, data: 'Not found' });
  });

  describe('changes (step 2, A2)', () => {
    let restaurants: string;
    let fresh: string[];
    const txnIds = async (token: string) =>
      (
        (
          await call(token, 'GetTransactions', {
            startDate: '2026-11-01',
            endDate: '2026-11-30',
            search: 'Fresh Market',
          })
        ).data as { transactions: { id: string; categoryId: string | null; displayName: string }[] }
      ).transactions;

    beforeAll(async () => {
      const groups = (await call(ids.benToken!, 'GetCategories')).data as {
        categories: { id: string; name: string }[];
      }[];
      restaurants = groups.flatMap((g) => g.categories).find((c) => c.name === 'Restaurants')!.id;
      fresh = (await txnIds(ids.benToken!)).map((t) => t.id);
    });

    it('lists change tools only to a token that may change things', async () => {
      const read = (await mcp(ids.vicToken!, 'tools/list')).body.result.tools as { name: string }[];
      expect(read.map((t) => t.name)).not.toContain('UpdateTransaction');
      const write = (await mcp(ids.benToken!, 'tools/list')).body.result.tools as {
        name: string;
      }[];
      expect(write.map((t) => t.name)).toEqual(
        expect.arrayContaining([
          'UpdateTransaction',
          'BulkRecategorizeTransactions',
          'CreateRule',
          'ApplyRuleToExistingTransactions',
          'RevertTransactionChangeBatch',
        ]),
      );
    });

    it('says what a bulk change would do, changes it in one batch, and reverts it', async () => {
      const dry = await call(ids.benToken!, 'BulkRecategorizeTransactions', {
        transactionIds: fresh,
        categoryId: restaurants,
        dryRun: true,
      });
      expect(dry.data).toMatchObject({ dryRun: true, wouldChange: fresh, alreadyThat: [] });
      expect((await txnIds(ids.benToken!)).every((t) => t.categoryId === ids.groceries)).toBe(true);

      const res = await call(ids.benToken!, 'BulkRecategorizeTransactions', {
        transactionIds: fresh,
        categoryId: restaurants,
      });
      const batch = (res.data as { changeBatchId: string }).changeBatchId;
      expect(batch).toMatch(/^[0-9a-f-]{36}$/);
      expect((await txnIds(ids.benToken!)).every((t) => t.categoryId === restaurants)).toBe(true);
      // In the activity, as Ben's.
      const { rows } = await owner.query(
        `SELECT count(*)::int AS n FROM audit_events
         WHERE household_id = $1 AND action = 'change_batch.recorded'`,
        [hid],
      );
      expect(rows[0].n).toBeGreaterThan(0);

      const back = await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: batch,
      });
      expect(back.data).toMatchObject({ reverted: expect.arrayContaining(fresh), skipped: [] });
      expect((await txnIds(ids.benToken!)).every((t) => t.categoryId === ids.groceries)).toBe(true);
      // Once.
      const again = await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: batch,
      });
      expect(again.isError).toBe(true);
    });

    it('leaves a transaction changed since as it is, and says so', async () => {
      const [first, second] = fresh as [string, string];
      const res = await call(ids.benToken!, 'BulkUpdateTransactions', {
        transactionIds: [first, second],
        needsReview: false,
      });
      const batch = (res.data as { changeBatchId: string }).changeBatchId;
      // Ann renames one of them afterwards.
      const annWrite = (
        await ann.post(tokens(), { name: 'Ann write', scope: 'write', expiresInDays: 30 })
      ).body.data.token as string;
      ids.annWrite = annWrite;
      await call(annWrite, 'UpdateTransaction', {
        transactionId: first,
        merchantName: 'Fresh Mkt',
      });
      const back = await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: batch,
      });
      expect(back.data).toEqual({
        changeBatchId: batch,
        reverted: [second],
        skipped: [{ transactionId: first, reason: 'changed_since' }],
      });
    });

    it('reverts only your own batches', async () => {
      const res = await call(ids.annWrite!, 'UpdateTransaction', {
        transactionId: fresh[1],
        merchantName: 'Fresh Market (Ann)',
      });
      const batch = (res.data as { changeBatchId: string }).changeBatchId;
      const ben = await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: batch,
      });
      expect(ben).toEqual({ isError: true, data: 'Not found' });
      const annBack = await call(ids.annWrite!, 'RevertTransactionChangeBatch', {
        changeBatchId: batch,
      });
      expect((annBack.data as { reverted: string[] }).reverted).toEqual([fresh[1]]);
    });

    it('[TXN-04/MEM] can’t change what its member can’t: Ann’s private account', async () => {
      const { rows } = await owner.query(`SELECT id FROM transactions WHERE account_id = $1`, [
        ids.annPrivate,
      ]);
      const res = await call(ids.benToken!, 'UpdateTransaction', {
        transactionId: rows[0].id,
        merchantName: 'Mine now',
      });
      expect(res.isError).toBe(true);
    });

    it('adds a transaction in a batch, which reverting removes', async () => {
      const res = await call(ids.benToken!, 'CreateTransaction', {
        accountId: ids.joint,
        date: '2026-11-25',
        amount: -12.5,
        merchantName: 'Corner Cafe',
        categoryId: restaurants,
      });
      const made = res.data as {
        changeBatchId: string;
        transaction: { id: string; amount: number };
      };
      expect(made.transaction.amount).toBe(-12.5);
      await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: made.changeBatchId,
      });
      const { rows } = await owner.query('SELECT deleted_at FROM transactions WHERE id = $1', [
        made.transaction.id,
      ]);
      expect(rows[0].deleted_at).not.toBeNull();
    });

    it('makes a rule, previews it on past transactions, applies it in a batch, and reverts it', async () => {
      const rule = (
        await call(ids.benToken!, 'CreateRule', {
          name: 'Fresh Market is dining',
          conditions: { description: { op: 'contains', value: 'Fresh Market' } },
          actions: { categoryId: restaurants },
        })
      ).data as { id: string };
      const dry = await call(ids.benToken!, 'ApplyRuleToExistingTransactions', {
        ruleId: rule.id,
        dryRun: true,
      });
      expect(dry.data).toMatchObject({ dryRun: true, total: 2 });
      const applied = await call(ids.benToken!, 'ApplyRuleToExistingTransactions', {
        ruleId: rule.id,
      });
      const batch = applied.data as { changeBatchId: string; changed: number };
      expect(batch.changed).toBe(2);
      expect((await txnIds(ids.benToken!)).every((t) => t.categoryId === restaurants)).toBe(true);
      const back = await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: batch.changeBatchId,
      });
      expect((back.data as { reverted: string[] }).reverted).toHaveLength(2);
      expect((await txnIds(ids.benToken!)).every((t) => t.categoryId === ids.groceries)).toBe(true);
      await call(ids.benToken!, 'DeleteRule', { ruleId: rule.id });
    });
  });

  describe('budget, goal and account changes (step 3, #206)', () => {
    /** The first object anywhere in `v` about this category. */
    const rowFor = (v: unknown, categoryId: string): Record<string, unknown> | undefined => {
      if (Array.isArray(v)) {
        for (const x of v) {
          const r = rowFor(x, categoryId);
          if (r) return r;
        }
      } else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (o.categoryId === categoryId) return o;
        for (const x of Object.values(o)) {
          const r = rowFor(x, categoryId);
          if (r) return r;
        }
      }
      return undefined;
    };
    let savings: string;

    it('lists the step 3 tools to a change token, and only GetSharedCosts to a read one', async () => {
      const names = async (token: string) =>
        ((await mcp(token, 'tools/list')).body.result.tools as { name: string }[]).map(
          (t) => t.name,
        );
      const read = await names(ids.vicToken!);
      expect(read).toContain('GetSharedCosts');
      expect(read).not.toContain('SetBudgetAmount');
      expect(await names(ids.benToken!)).toEqual(
        expect.arrayContaining([
          'SetBudgetAmount',
          'MoveBudgetAmount',
          'CreateGoal',
          'UpdateGoal',
          'DeleteGoal',
          'AllocateToGoal',
          'ReduceGoalAllocation',
          'CreateManualAccount',
          'UpdateAccount',
          'CloseAccount',
          'UpdateAccountBalanceHistory',
          'SetTransactionAttribution',
        ]),
      );
    });

    it('adds an account with no bank, writes its balance history, and changes it', async () => {
      const made = await call(ids.benToken!, 'CreateManualAccount', {
        name: 'Ben’s savings',
        accountType: 'depository',
        subtype: 'savings',
        initialBalance: '1200.50',
      });
      expect(made.isError, String(made.data)).toBe(false);
      savings = (made.data as { id: string }).id;

      const balances = [
        { date: '2026-10-01', balance: 1000 },
        { date: '2026-11-01', balance: 1500.25 },
      ];
      const preview = await call(ids.benToken!, 'UpdateAccountBalanceHistory', {
        accountId: savings,
        balances: JSON.stringify(balances),
        dryRun: true,
      });
      expect(preview.data).toMatchObject({ dryRun: true, from: '2026-10-01', written: 2 });
      const written = await call(ids.benToken!, 'UpdateAccountBalanceHistory', {
        accountId: savings,
        balances,
      });
      expect(written.data).toMatchObject({ dryRun: false, to: '2026-11-01', written: 2 });
      const details = (
        await call(ids.benToken!, 'GetAccountDetails', {
          accountId: savings,
          startDate: '2026-09-01',
          endDate: '2026-11-30',
        })
      ).data as { balances: { asOf: string; amount: number }[] };
      expect(details.balances).toEqual(
        expect.arrayContaining([expect.objectContaining({ asOf: '2026-11-01', amount: 1500.25 })]),
      );

      const dry = await call(ids.benToken!, 'UpdateAccount', {
        accountId: savings,
        name: 'Rainy day',
        dryRun: true,
      });
      expect(dry.data).toEqual({
        dryRun: true,
        changes: { name: { from: 'Ben’s savings', to: 'Rainy day' } },
      });
      const renamed = await call(ids.benToken!, 'UpdateAccount', {
        accountId: savings,
        name: 'Rainy day',
      });
      expect(renamed.data).toMatchObject({ name: 'Rainy day' });
    });

    it('can’t touch an account its member doesn’t own', async () => {
      for (const [tool, args] of [
        ['CloseAccount', { accountId: ids.annPrivate }],
        ['UpdateAccount', { accountId: ids.annPrivate, name: 'Mine now' }],
        [
          'UpdateAccountBalanceHistory',
          { accountId: ids.annPrivate, balances: [{ date: '2026-11-01', balance: 1 }] },
        ],
      ] as const) {
        expect((await call(ids.benToken!, tool, args)).isError, tool).toBe(true);
      }
    });

    it('makes a goal, puts money toward it, takes some back, changes it and deletes it', async () => {
      const made = await call(ids.benToken!, 'CreateGoal', {
        name: 'Bike',
        targetAmount: 800,
        scope: 'mine',
      });
      expect(made.isError, String(made.data)).toBe(false);
      const goalId = (made.data as { id: string }).id;
      const claimOf = (g: unknown) =>
        (g as { claims: { accountId: string; amount: number | null }[] }).claims.find(
          (c) => c.accountId === savings,
        );

      const put = await call(ids.benToken!, 'AllocateToGoal', {
        goalId,
        accountId: savings,
        amount: 300,
      });
      expect(claimOf(put.data)?.amount).toBe(300);
      const back = await call(ids.benToken!, 'ReduceGoalAllocation', {
        goalId,
        accountId: savings,
        amount: 100,
      });
      expect(claimOf(back.data)?.amount).toBe(200);
      const tooMuch = await call(ids.benToken!, 'ReduceGoalAllocation', {
        goalId,
        accountId: savings,
        amount: 500,
      });
      expect(tooMuch.isError).toBe(true);
      // Nobody else's account: Ann's private one isn't Ben's to claim.
      expect(
        (
          await call(ids.benToken!, 'AllocateToGoal', {
            goalId,
            accountId: ids.annPrivate,
            amount: 1,
          })
        ).isError,
      ).toBe(true);

      const changed = await call(ids.benToken!, 'UpdateGoal', {
        goalId,
        name: 'Better bike',
        targetAmount: 1000,
      });
      expect(changed.data).toMatchObject({ name: 'Better bike', target: 1000 });

      const closing = await call(ids.benToken!, 'CloseAccount', {
        accountId: savings,
        dryRun: true,
      });
      expect(closing.data).toMatchObject({
        dryRun: true,
        goals: [{ id: goalId, name: 'Better bike' }],
      });

      const all = await call(ids.benToken!, 'ReduceGoalAllocation', {
        goalId,
        accountId: savings,
        amount: 200,
      });
      expect(claimOf(all.data)).toBeUndefined();
      expect((await call(ids.benToken!, 'DeleteGoal', { goalId })).data).toEqual({
        deleted: goalId,
      });
      const left = (await call(ids.benToken!, 'GetGoals')).data as { goals: { id: string }[] };
      expect(left.goals.map((g) => g.id)).not.toContain(goalId);
    });

    it('closes an account', async () => {
      await call(ids.benToken!, 'CloseAccount', { accountId: savings });
      const open = (await call(ids.benToken!, 'GetAccounts')).data as { id: string }[];
      expect(open.map((a) => a.id)).not.toContain(savings);
    });

    it('sets and moves budget amounts; a viewer’s read token can’t', async () => {
      const budget = await ann.post(`/api/v1/households/${hid}/budgets`, { amounts: [] });
      expect(budget.status).toBe(201);
      const groups = (await call(ids.benToken!, 'GetCategories')).data as {
        categories: { id: string; name: string }[];
      }[];
      const restaurants = groups
        .flatMap((g) => g.categories)
        .find((c) => c.name === 'Restaurants')!.id;
      const month = ((await call(ids.benToken!, 'GetBudget')).data as { month: string }).month;

      const set = await call(ids.benToken!, 'SetBudgetAmount', {
        month: `${month}-01`,
        categoryId: ids.groceries,
        amount: 500,
      });
      expect(set.isError, String(set.data)).toBe(false);
      expect(Object.values(rowFor(set.data, ids.groceries!)!)).toContain(500);

      // Money moves between lines in a zero-based budget, as in the app.
      expect(
        (
          await ann.request(
            'PUT',
            `/api/v1/households/${hid}/budgets/${budget.body.data.id}/strategy`,
            {
              strategy: 'zero_based',
              fromMonth: month,
            },
          )
        ).status,
      ).toBe(200);

      const moved = await call(ids.benToken!, 'MoveBudgetAmount', {
        month,
        fromCategoryId: ids.groceries,
        toCategoryId: restaurants,
        amount: 125,
      });
      expect(moved.isError, String(moved.data)).toBe(false);
      expect(Object.values(rowFor(moved.data, ids.groceries!)!)).toContain(375);
      expect(Object.values(rowFor(moved.data, restaurants)!)).toContain(125);

      expect((await call(ids.benToken!, 'SetBudgetAmount', { month, amount: 1 })).isError).toBe(
        true,
      );
      expect(
        (
          await call(ids.vicToken!, 'SetBudgetAmount', {
            month,
            categoryId: ids.groceries,
            amount: 1,
          })
        ).isError,
      ).toBe(true);
    });

    it('says who a joint purchase is for, and the shared costs follow', async () => {
      const [txn] = (
        (
          await call(ids.benToken!, 'GetTransactions', {
            startDate: '2026-11-01',
            endDate: '2026-11-30',
            accountIds: [ids.joint],
          })
        ).data as { transactions: { id: string }[] }
      ).transactions;
      const set = await call(ids.benToken!, 'SetTransactionAttribution', {
        transactionId: txn!.id,
        attribution: [
          { memberId: ids.ann, share: 66.67 },
          { memberId: ids.ben, share: 33.33 },
        ],
      });
      expect(set.isError, String(set.data)).toBe(false);
      const costs = await call(ids.benToken!, 'GetSharedCosts', { month: '2026-11' });
      expect(costs.isError, String(costs.data)).toBe(false);
      expect(costs.data).toHaveProperty('balances');
      // Ann's private purchase isn't Ben's to say anything about.
      const secret = await owner.query(
        `SELECT id FROM transactions WHERE household_id = $1 AND display_name = 'Secret shop'`,
        [hid],
      );
      expect(
        (
          await call(ids.benToken!, 'SetTransactionAttribution', {
            transactionId: secret.rows[0].id,
            attribution: [{ memberId: ids.ben }],
          })
        ).isError,
      ).toBe(true);
    });
  });

  describe('holdings (#142)', () => {
    let brokerage = '';

    it('finds a ticker, then sets what an account holds: a dry run first', async () => {
      await owner.query(
        `INSERT INTO symbol_directory (symbol, name, kind, source)
         VALUES ('VTI', 'Vanguard Total Stock Market ETF', 'etf', 'nasdaq') ON CONFLICT DO NOTHING`,
      );
      const found = await call(ids.vicToken!, 'SearchSecurities', { query: 'vti' });
      expect(found.data).toEqual([
        expect.objectContaining({ ticker: 'VTI', name: 'Vanguard Total Stock Market ETF' }),
      ]);
      const made = await call(ids.benToken!, 'CreateManualAccount', {
        name: 'Ben’s 401(k)',
        accountType: 'investment',
      });
      expect(made.isError, String(made.data)).toBe(false);
      brokerage = (made.data as { id: string }).id;
      const args = {
        accountId: brokerage,
        holdings: [
          { ticker: 'vti', shares: 10 },
          { name: 'Target Retirement 2055 Trust', shares: 5, unitPrice: 60 },
        ],
        cash: 100.5,
      };
      const dry = await call(ids.benToken!, 'UpdateHoldings', { ...args, dryRun: true });
      expect(dry.isError, String(dry.data)).toBe(false);
      expect(dry.data).toMatchObject({ dryRun: true, transfers: 3 });
      expect(
        (dry.data as { changes: { name: string; from: string; to: string }[] }).changes,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Vanguard Total Stock Market ETF', from: '0', to: '10' }),
          expect.objectContaining({ name: 'Cash', to: '100.5' }),
        ]),
      );
      // Nothing changed.
      const none = await owner.query(
        `SELECT count(*)::int AS n FROM securities WHERE name = 'Target Retirement 2055 Trust'`,
      );
      expect(none.rows[0].n).toBe(0);

      const done = await call(ids.benToken!, 'UpdateHoldings', args);
      expect(done.data).toMatchObject({ dryRun: false, transfers: 3 });
      const inv = (await call(ids.benToken!, 'GetInvestments')).data as {
        holdings: {
          security: { ticker: string | null; name: string };
          quantity: string;
          value: number | null;
        }[];
      };
      const trust = inv.holdings.find((h) => h.security.name === 'Target Retirement 2055 Trust');
      expect(trust).toMatchObject({ quantity: '5', value: 300 });
      expect(inv.holdings.find((h) => h.security.ticker === 'VTI')).toMatchObject({
        quantity: '10',
        security: { name: 'Vanguard Total Stock Market ETF' },
      });
      // The same again changes nothing.
      expect((await call(ids.benToken!, 'UpdateHoldings', args)).data).toMatchObject({
        transfers: 0,
      });
    });

    it('is a change token’s, for an account its member owns', async () => {
      const tools = (
        (await mcp(ids.vicToken!, 'tools/list')).body.result.tools as {
          name: string;
        }[]
      ).map((t) => t.name);
      expect(tools).toContain('SearchSecurities');
      expect(tools).not.toContain('UpdateHoldings');
      expect(
        (await call(ids.benToken!, 'UpdateHoldings', { accountId: ids.annPrivate, cash: 1 }))
          .isError,
      ).toBe(true);
      expect(
        (
          await call(ids.benToken!, 'UpdateHoldings', {
            accountId: brokerage,
            holdings: [{ shares: 1 }],
          })
        ).isError,
      ).toBe(true);
    });
  });

  describe('performance and allocation (#144, #145)', () => {
    it('reads allocation by class, and performance, for the accounts with holdings', async () => {
      const allocation = (await call(ids.benToken!, 'GetAllocation', {})).data as {
        slices: { key: string; label: string; value: number; share: number }[];
        unclassified: string[];
      };
      // VTI is on Fiscus's list as US stocks.
      expect(allocation.slices.find((s) => s.key === 'us_stocks')).toBeDefined();
      expect(allocation.unclassified).toEqual([]);
      const byAccount = (await call(ids.benToken!, 'GetAllocation', { by: 'account' })).data as {
        slices: { label: string }[];
      };
      expect(byAccount.slices.map((s) => s.label)).toContain('Ben’s 401(k)');

      const perf = await call(ids.benToken!, 'GetInvestmentPerformance', { range: 'all_time' });
      expect(perf.isError, String(perf.data)).toBe(false);
      expect(perf.data).toMatchObject({
        currency: expect.any(String),
        measuredFrom: expect.any(String),
        leftOut: expect.any(Object),
      });
      // In currency units, as every tool answers.
      expect(Object.keys(perf.data as object)).toContain('contributed');
    });

    it('sets a security’s class for the household; a viewer’s token can’t', async () => {
      const inv = (await call(ids.benToken!, 'GetInvestments')).data as {
        holdings: { security: { id: string; name: string }; classification: { source: string } }[];
      };
      // A fund with no ticker entered as a stock counts by its type until it's set.
      expect(
        inv.holdings.find((h) => h.security.name === 'Target Retirement 2055 Trust')!.classification
          .source,
      ).toBe('type');
      const trust = inv.holdings.find((h) => h.security.name === 'Target Retirement 2055 Trust')!;
      const set = await call(ids.benToken!, 'SetSecurityClass', {
        securityId: trust.security.id,
        assetClass: 'bonds',
        sector: null,
      });
      expect(set.isError, String(set.data)).toBe(false);
      const classOf = async () =>
        (
          (await call(ids.benToken!, 'GetInvestments')).data as {
            holdings: { security: { name: string }; classification: unknown }[];
          }
        ).holdings.find((h) => h.security.name === 'Target Retirement 2055 Trust')!.classification;
      expect(await classOf()).toEqual({ classes: { bonds: 1 }, source: 'household', sector: null });
      const bonds = (await call(ids.benToken!, 'GetAllocation', {})).data as {
        slices: { key: string }[];
      };
      expect(bonds.slices.map((x) => x.key)).toContain('bonds');
      const tools = (
        (await mcp(ids.vicToken!, 'tools/list')).body.result.tools as { name: string }[]
      ).map((t) => t.name);
      expect(tools).toContain('GetAllocation');
      expect(tools).not.toContain('SetSecurityClass');
    });
  });

  describe('transfers', () => {
    it('suggests, links and unlinks a transfer between accounts a member owns', async () => {
      const savings = await account('Ben’s savings', [ids.ben!]);
      const make = async (accountId: string, amount: number) => {
        const res = await call(ids.benToken!, 'CreateTransaction', {
          accountId,
          date: '2026-11-20',
          amount,
          merchantName: 'Transfer',
        });
        expect(res.isError, String(res.data)).toBe(false);
        return (res.data as { transaction: { id: string } }).transaction.id;
      };
      const out = await make(ids.joint!, -250);
      const into = await make(savings, 250);
      // A unique pair is linked as it comes in; unlinking puts it back to two transactions.
      expect((await call(ids.benToken!, 'UnlinkTransfer', { transactionId: out })).isError).toBe(
        false,
      );
      const candidates = (
        await call(ids.benToken!, 'GetTransferCandidates', { transactionId: out })
      ).data as { id: string; amount: number }[];
      expect(candidates.map((c) => c.id)).toContain(into);
      const suggestions = (await call(ids.vicToken!, 'GetTransferSuggestions', { limit: 5 }))
        .data as { counts: { suggested: number } };
      expect(suggestions.counts).toBeDefined();

      const linked = await call(ids.benToken!, 'LinkTransfers', { pairs: [{ out, into }] });
      expect(linked.isError, String(linked.data)).toBe(false);
      expect(linked.data).toMatchObject({ linked: 1, refused: [] });
      const group = async (txId: string) =>
        (await owner.query(`SELECT transfer_group_id AS g FROM transactions WHERE id = $1`, [txId]))
          .rows[0].g as string | null;
      expect(await group(out)).not.toBeNull();
      expect(await group(out)).toBe(await group(into));
      // Linking again is refused, not an error for the call.
      expect(
        (await call(ids.benToken!, 'LinkTransfers', { pairs: [{ out, into }] })).data,
      ).toMatchObject({
        linked: 0,
        refused: [expect.objectContaining({ id: out, code: 'already_linked' })],
      });

      expect((await call(ids.benToken!, 'UnlinkTransfer', { transactionId: into })).isError).toBe(
        false,
      );
      expect(await group(out)).toBeNull();
      expect(await group(into)).toBeNull();
    });

    it('marks a transfer with no other side as external, and reverts it', async () => {
      const res = await call(ids.benToken!, 'CreateTransaction', {
        accountId: ids.joint,
        date: '2026-11-01',
        amount: -75,
        merchantName: 'Transfer to Ally',
      });
      const lonely = (res.data as { transaction: { id: string } }).transaction.id;
      const external = async () =>
        (
          await owner.query(`SELECT transfer_external AS x FROM transactions WHERE id = $1`, [
            lonely,
          ])
        ).rows[0].x as boolean;

      const dry = await call(ids.benToken!, 'BulkUpdateTransactions', {
        transactionIds: [lonely],
        externalTransfer: true,
        dryRun: true,
      });
      expect(dry.data).toMatchObject({ wouldChange: [lonely], alreadyThat: [] });
      expect(await external()).toBe(false);

      const bulk = await call(ids.benToken!, 'BulkUpdateTransactions', {
        transactionIds: [lonely],
        externalTransfer: true,
      });
      expect(bulk.isError, String(bulk.data)).toBe(false);
      expect(await external()).toBe(true);
      const back = await call(ids.benToken!, 'RevertTransactionChangeBatch', {
        changeBatchId: (bulk.data as { changeBatchId: string }).changeBatchId,
      });
      expect(back.data).toMatchObject({ reverted: [lonely] });
      expect(await external()).toBe(false);

      const one = await call(ids.benToken!, 'UpdateTransaction', {
        transactionId: lonely,
        externalTransfer: true,
      });
      expect(one.isError, String(one.data)).toBe(false);
      expect(
        (one.data as { transaction: { transferExternal: boolean } }).transaction,
      ).toMatchObject({ transferExternal: true });

      const off = await call(ids.benToken!, 'MarkExternalTransfer', {
        transactionIds: [lonely],
        external: false,
      });
      expect(off.isError, String(off.data)).toBe(false);
      expect(await external()).toBe(false);
      const dryOn = await call(ids.benToken!, 'MarkExternalTransfer', {
        transactionIds: [lonely],
        dryRun: true,
      });
      expect(dryOn.data).toMatchObject({ wouldChange: [lonely] });
      const on = await call(ids.benToken!, 'MarkExternalTransfer', { transactionIds: [lonely] });
      expect(on.data).toMatchObject({ updated: [lonely], changeBatchId: expect.any(String) });
      expect(await external()).toBe(true);
    });

    it('is a change token’s, for accounts its member owns', async () => {
      const tools = (
        (await mcp(ids.vicToken!, 'tools/list')).body.result.tools as {
          name: string;
        }[]
      ).map((t) => t.name);
      expect(tools).toEqual(
        expect.arrayContaining(['GetTransferSuggestions', 'GetTransferCandidates']),
      );
      expect(tools).not.toContain('LinkTransfers');
      expect(tools).not.toContain('UnlinkTransfer');
      expect(tools).not.toContain('MarkExternalTransfer');
    });
  });

  it('[TOK-01/MEM] notes when a token was used, and stops it the moment it’s revoked', async () => {
    const used = (await ben.get(tokens())).body.data[0];
    expect(used.lastUsedAt).not.toBeNull();
    expect((await ben.delete(tokens(`/${ids.benTokenId}`))).status).toBe(204);
    expect((await mcp(ids.benToken!, 'tools/list')).status).toBe(401);
    expect((await ben.get(tokens())).body.data).toEqual([]);
  });
});
