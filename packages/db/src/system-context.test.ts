// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './testing.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest();
const COLORS = ['#111111', '#222222', '#333333'];

/**
 * System context works only for a session logged in as fiscus_worker (migration 0029, #376), so
 * SQL that reaches the database as fiscus_app (the api) can't claim to be a worker job. What the api
 * needed it for is a handful of definer functions (migration 0028, #271), each checking the context
 * it's called in.
 */
describe('system context belongs to the worker', () => {
  let tdb: TestDatabase;
  let owner: pg.Client;
  let app: pg.Client;
  let worker: pg.Client;

  const H = randomUUID();
  const X = randomUUID();
  const person = (role: 'owner' | 'member' | 'viewer', household: string) => ({
    user: randomUUID(),
    member: randomUUID(),
    email: `${randomUUID()}@system.test`,
    role,
    household,
  });
  const people = {
    a: person('owner', H),
    b: person('member', H),
    v: person('viewer', H),
    z: person('owner', X),
  };
  const newcomer = { user: randomUUID(), email: `${randomUUID()}@system.test` };
  const hidden = randomUUID(); // a's private account
  const shared = randomUUID();
  const token = 'invite-token';
  let c1: string;
  let c2: string;
  let cx: string;

  type Ctx = { household?: string; member?: string; user?: string; system?: boolean };
  /** One rolled-back transaction as `client`, in the given context. */
  async function as<T>(client: pg.Client, ctx: Ctx, fn: (q: pg.Client) => Promise<T>) {
    await client.query('BEGIN');
    try {
      await client.query(
        `SELECT set_config('app.household_id', $1, true), set_config('app.member_id', $2, true),
                set_config('app.user_id', $3, true), set_config('app.system', $4, true)`,
        [ctx.household ?? '', ctx.member ?? '', ctx.user ?? '', ctx.system ? 'on' : 'off'],
      );
      return await fn(client);
    } finally {
      await client.query('ROLLBACK');
    }
  }
  const member = (p: (typeof people)[keyof typeof people]): Ctx => ({
    household: p.household,
    member: p.member,
    user: p.user,
  });
  const count = async (q: pg.Client, table: string) =>
    (await q.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;
  const error = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return undefined;
    } catch (err) {
      return (err as Error).message;
    }
  };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    app = new pg.Client({ connectionString: tdb.appUrl });
    worker = new pg.Client({ connectionString: tdb.workerUrl });
    await Promise.all([owner.connect(), app.connect(), worker.connect()]);

    await owner.query(
      `INSERT INTO households (id, name, base_currency, timezone) VALUES ($1, 'H', 'USD', 'UTC'), ($2, 'X', 'USD', 'UTC')`,
      [H, X],
    );
    for (const p of [...Object.values(people), newcomer]) {
      await owner.query(`INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Name')`, [
        p.user,
        p.email,
      ]);
    }
    for (const p of Object.values(people)) {
      await owner.query(
        `INSERT INTO household_members (id, household_id, user_id, role, display_name, color)
         VALUES ($1, $2, $3, $4, 'Name', $5)`,
        [p.member, p.household, p.user, p.role, COLORS[0]],
      );
    }
    await owner.query(
      `SELECT fiscus_seed_default_categories($1), fiscus_seed_default_categories($2)`,
      [H, X],
    );
    const categories = async (h: string) =>
      (
        await owner.query(
          `SELECT id FROM categories WHERE household_id = $1 AND system_key IS NULL ORDER BY name LIMIT 2`,
          [h],
        )
      ).rows.map((r) => r.id as string);
    [c1, c2] = (await categories(H)) as [string, string];
    [cx] = (await categories(X)) as [string];

    for (const [id, visibility] of [
      [hidden, 'private'],
      [shared, 'full'],
    ]) {
      await owner.query('BEGIN');
      await owner.query(
        `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode)
         VALUES ($1, $2, 'acct', 'depository', 'USD', $3, 'transactions')`,
        [id, H, visibility],
      );
      await owner.query(
        `INSERT INTO account_owners (account_id, member_id, household_id, share_bps) VALUES ($1, $2, $3, 10000)`,
        [id, people.a.member, H],
      );
      await owner.query('COMMIT');
      await owner.query(
        `INSERT INTO transactions (id, household_id, account_id, amount_minor, currency, authorized_date,
           original_description, display_name, source, category_id)
         VALUES (gen_random_uuid(), $1, $2, -1000, 'USD', '2026-01-01', 'desc', 'name', 'manual', $3)`,
        [H, id, c1],
      );
    }
    await owner.query(
      `INSERT INTO invites (id, household_id, email, role, token_hash, expires_at, invited_by_member_id)
       VALUES (gen_random_uuid(), $1, $2, 'member', $3, now() + interval '1 day', $4)`,
      [H, newcomer.email, sha256(token), people.a.member],
    );
    for (const h of [H, X]) {
      await owner.query(
        `INSERT INTO household_keys (household_id, version, wrapped_key, master_key_version)
         VALUES ($1, 1, '\\x00', 1)`,
        [h],
      );
    }
    // Two chained events in H, one about the account b can't see.
    await owner.query(
      `INSERT INTO audit_events (actor_kind, household_id, action, seq, entry_hash, account_id, visible_to_household)
       VALUES ('system', $1, 'one', 1, '\\x00', NULL, true), ('system', $1, 'two', 2, '\\x00', $2, true)`,
      [H, hidden],
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.all([owner?.end(), app?.end(), worker?.end()]);
    await tdb?.stop();
  });

  const TABLES = [
    'households',
    'household_members',
    'invites',
    'household_keys',
    'accounts',
    'transactions',
  ];

  it('gives the app role nothing for system context', async () => {
    await as(app, { household: H, system: true }, async (q) => {
      for (const table of TABLES) expect([table, await count(q, table)]).toEqual([table, 0]);
      // audit_events also shows instance-level events (no household) to anyone: none of H's.
      expect(
        (await q.query('SELECT 1 FROM audit_events WHERE household_id = $1', [H])).rowCount,
      ).toBe(0);
    });
  });

  it("gives the worker the whole household in system context, and only that household's", async () => {
    await as(worker, { household: H, system: true }, async (q) => {
      expect(await count(q, 'households')).toBe(1);
      expect(await count(q, 'household_members')).toBe(3);
      expect(await count(q, 'accounts')).toBe(2);
      expect(await count(q, 'transactions')).toBe(2);
      expect(await count(q, 'household_keys')).toBe(1);
    });
    await as(worker, { household: H }, async (q) => expect(await count(q, 'transactions')).toBe(0));
  });

  it("doesn't let the app role become the worker", async () => {
    expect(await error(() => as(app, {}, (q) => q.query('SET ROLE fiscus_worker')))).toMatch(
      /permission denied/,
    );
  });

  describe('fiscus_create_household', () => {
    const create = (q: pg.Client) =>
      q.query(`SELECT fiscus_create_household('New', 'USD', 'UTC', NULL, $1) AS m`, [COLORS[0]]);

    it('makes the context user the owner of a new household', async () => {
      const id = randomUUID();
      await as(app, { household: id, user: newcomer.user }, async (q) => {
        const m = (await create(q)).rows[0].m;
        await q.query(`SELECT set_config('app.member_id', $1, true)`, [m]);
        expect(
          (await q.query('SELECT role FROM household_members WHERE id = $1', [m])).rows,
        ).toEqual([{ role: 'owner' }]);
      });
    });

    it('never adds an owner to an existing household', async () => {
      expect(await error(() => as(app, { household: H, user: newcomer.user }, create))).toMatch(
        /duplicate key/,
      );
    });

    it('needs a user, and no member', async () => {
      expect(await error(() => as(app, { household: randomUUID() }, create))).toMatch(/needs/);
      expect(await error(() => as(app, member(people.a), create))).toMatch(/needs/);
    });
  });

  describe('fiscus_join_household', () => {
    const join = (q: pg.Client, t = token) =>
      q.query('SELECT member_id, invite_id FROM fiscus_join_household($1, $2)', [
        sha256(t),
        COLORS,
      ]);

    it('joins the invited user, once, with a free color', async () => {
      await as(app, { household: H, user: newcomer.user }, async (q) => {
        const { rows } = await join(q);
        expect(rows).toHaveLength(1);
        await q.query(`SELECT set_config('app.member_id', $1, true)`, [rows[0].member_id]);
        expect(
          (
            await q.query('SELECT role, color FROM household_members WHERE id = $1', [
              rows[0].member_id,
            ])
          ).rows,
        ).toEqual([{ role: 'member', color: COLORS[1] }]);
        // The invite is used now (and the user's a member anyway).
        await q.query(`SELECT set_config('app.member_id', '', true)`);
        expect((await join(q)).rows).toEqual([]);
      });
    });

    it('needs the token, for the invite household, and the invited email', async () => {
      await as(app, { household: H, user: newcomer.user }, async (q) =>
        expect((await join(q, 'wrong')).rows).toEqual([]),
      );
      await as(app, { household: X, user: newcomer.user }, async (q) =>
        expect((await join(q)).rows).toEqual([]),
      );
      expect(await error(() => as(app, { household: H, user: people.z.user }, join))).toMatch(
        /another email/,
      );
    });
  });

  describe('deleting a category', () => {
    const reassign = (q: pg.Client, to = c2) =>
      q.query('SELECT fiscus_reassign_category($1, $2) AS n', [c1, to]);

    it("moves every transaction, including ones the member can't see", async () => {
      await as(app, member(people.b), async (q) => {
        expect(await count(q, 'transactions')).toBe(1);
        expect((await q.query('SELECT fiscus_category_in_use($1) AS u', [c1])).rows[0].u).toBe(
          true,
        );
        expect((await reassign(q)).rows[0].n).toBe(2);
        expect((await q.query('SELECT fiscus_category_in_use($1) AS u', [c1])).rows[0].u).toBe(
          false,
        );
      });
    });

    it('only for an owner or member of the household, between its own categories', async () => {
      expect(await error(() => as(app, member(people.v), reassign))).toMatch(/may edit/);
      expect(await error(() => as(app, { household: H }, reassign))).toMatch(/may edit/);
      expect(await error(() => as(app, member(people.b), (q) => reassign(q, cx)))).toMatch(
        /household's/,
      );
      expect(await error(() => as(app, member(people.z), reassign))).toMatch(/household's/);
      await as(app, member(people.z), async (q) =>
        expect((await q.query('SELECT fiscus_category_in_use($1) AS u', [c1])).rows[0].u).toBe(
          false,
        ),
      );
    });
  });

  it("gives a member the household's whole activity chain to verify, and no one else", async () => {
    await as(app, member(people.b), async (q) => {
      expect(
        (await q.query('SELECT 1 FROM audit_events WHERE household_id = $1', [H])).rowCount,
      ).toBe(1);
      expect(
        (await q.query('SELECT seq FROM fiscus_household_chain()')).rows.map((r) => Number(r.seq)),
      ).toEqual([1, 2]);
    });
    await as(app, { household: H }, async (q) =>
      expect((await q.query('SELECT 1 FROM fiscus_household_chain()')).rowCount).toBe(0),
    );
  });

  it("gives a member the chain's hashes for a proof (#264), and nothing else about its events", async () => {
    await as(app, member(people.b), async (q) => {
      const { rows, fields } = await q.query(
        'SELECT * FROM fiscus_household_chain_leaves(0, 10, 10)',
      );
      expect(fields.map((f) => f.name)).toEqual(['seq', 'entry_hash', 'leaf', 'hash_version']);
      expect(rows.map((r) => Number(r.seq))).toEqual([1, 2]); // 2 is about a hidden account
      const range = async (after: number, until: number, limit: number) =>
        (
          await q.query('SELECT seq FROM fiscus_household_chain_leaves($1, $2, $3)', [
            after,
            until,
            limit,
          ])
        ).rows.map((r) => Number(r.seq));
      expect(await range(2, 10, 10)).toEqual([2]);
      expect(await range(0, 1, 10)).toEqual([1]);
      expect(await range(0, 10, 1)).toEqual([1]);
    });
    await as(app, { household: H }, async (q) =>
      expect(
        (await q.query('SELECT 1 FROM fiscus_household_chain_leaves(0, 10, 10)')).rowCount,
      ).toBe(0),
    );
    await as(app, member(people.z), async (q) =>
      expect(
        (await q.query('SELECT 1 FROM fiscus_household_chain_leaves(0, 10, 10)')).rowCount,
      ).toBe(0),
    );
    const { rows } = await owner.query(`
      SELECT r.rolname FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname = 'fiscus_household_chain_leaves'`);
    expect(rows).toEqual([{ rolname: 'fiscus_definer' }]);
  });

  it('reads wrapped household keys by household (useless without the master key)', async () => {
    await as(app, {}, async (q) => {
      const { rows } = await q.query('SELECT version FROM fiscus_household_key($1, NULL)', [X]);
      expect(rows).toEqual([{ version: 1 }]);
    });
  });

  describe('fiscus_claim_due_connections', () => {
    // Due unless noted. Polled: ok, error (backing off), and disconnected ones still to end at the
    // provider. Not polled: setup (D4), login_required (only its owner fixes it, D11).
    const due = {
      ok: randomUUID(),
      error: randomUUID(),
      removal: randomUUID(),
      other: randomUUID(),
    };
    const notDue = {
      setup: randomUUID(),
      loginRequired: randomUUID(),
      disconnected: randomUUID(),
      leased: randomUUID(),
      later: randomUUID(),
      never: randomUUID(),
      disabled: randomUUID(),
    };
    const DISABLED = randomUUID();
    let second: pg.Client;

    beforeAll(async () => {
      await owner.query(
        `INSERT INTO households (id, name, base_currency, timezone, status) VALUES ($1, 'D', 'USD', 'UTC', 'disabled')`,
        [DISABLED],
      );
      const disabledOwner = randomUUID();
      await owner.query(
        `INSERT INTO household_members (id, household_id, user_id, role, display_name, color)
         VALUES ($1, $2, $3, 'owner', 'Name', '#000')`,
        [disabledOwner, DISABLED, people.z.user],
      );
      const rows: [string, string, string, string, string, boolean, string | null][] = [
        [due.ok, H, people.a.member, 'ok', '-1 minute', false, null],
        [due.error, H, people.b.member, 'error', '-1 hour', false, null],
        [due.removal, H, people.a.member, 'disconnected', '-1 second', true, null],
        [due.other, X, people.z.member, 'ok', '-1 day', false, '-1 second'],
        [notDue.setup, H, people.a.member, 'setup', '-1 minute', false, null],
        [notDue.loginRequired, H, people.a.member, 'login_required', '-1 minute', false, null],
        [notDue.disconnected, H, people.a.member, 'disconnected', '-1 minute', false, null],
        [notDue.leased, H, people.a.member, 'ok', '-1 minute', false, '5 minutes'],
        [notDue.later, H, people.a.member, 'ok', '1 hour', false, null],
        [notDue.disabled, DISABLED, disabledOwner, 'ok', '-1 minute', false, null],
      ];
      for (const [id, h, by, status, next, requested, lease] of rows) {
        await owner.query(
          `INSERT INTO connections (id, household_id, owner_member_id, provider, provider_item_id,
             status, next_sync_at, disconnect_requested, lease_until)
           VALUES ($1, $2, $3, 'plaid', gen_random_uuid()::text, $4, now() + $5::interval, $6,
                   now() + $7::interval)`,
          [id, h, by, status, next, requested, lease],
        );
      }
      await owner.query(
        `INSERT INTO connections (id, household_id, owner_member_id, provider, provider_item_id, status)
         VALUES ($1, $2, $3, 'simplefin', gen_random_uuid()::text, 'ok')`,
        [notDue.never, H, people.a.member],
      );
      second = new pg.Client({ connectionString: tdb.workerUrl });
      await second.connect();
    });
    afterAll(() => second?.end());

    const claim = (q: pg.Client, limit = 100) =>
      q.query(`SELECT * FROM fiscus_claim_due_connections($1, interval '10 minutes')`, [limit]);

    it('gives the app role nothing, in any context', async () => {
      for (const ctx of [{}, { household: H, system: true }, member(people.a)]) {
        await as(app, ctx, async (q) => expect((await claim(q)).rows).toEqual([]));
      }
    });

    it('gives the worker the due connections, as ids only, and leases them', async () => {
      await as(worker, {}, async (q) => {
        const { rows, fields } = await claim(q);
        expect(fields.map((f) => f.name)).toEqual(['connection_id', 'household_id']);
        expect(new Set(rows.map((r) => `${r.connection_id}:${r.household_id}`))).toEqual(
          new Set([
            `${due.ok}:${H}`,
            `${due.error}:${H}`,
            `${due.removal}:${H}`,
            `${due.other}:${X}`,
          ]),
        );
        // Leased: claimed again, nothing is due.
        expect((await claim(q)).rows).toEqual([]);
      });
    });

    it('takes the longest-waiting first, up to the limit', async () => {
      await as(worker, {}, async (q) =>
        expect((await claim(q, 2)).rows.map((r) => r.connection_id)).toEqual([
          due.other,
          due.error,
        ]),
      );
    });

    it('never gives two workers the same connection', async () => {
      await worker.query('BEGIN');
      await second.query('BEGIN');
      try {
        const first = (await claim(worker, 2)).rows.map((r) => r.connection_id as string);
        // The first worker hasn't committed: its rows are locked, and skipped.
        const rest = (await claim(second)).rows.map((r) => r.connection_id as string);
        expect(first).toHaveLength(2);
        expect(first.filter((id) => rest.includes(id))).toEqual([]);
        expect(new Set([...first, ...rest])).toEqual(new Set(Object.values(due)));
      } finally {
        await worker.query('ROLLBACK');
        await second.query('ROLLBACK');
      }
    });
  });

  describe('fiscus_finish_connection_job', () => {
    const insert = async (status: string, opts: { requested?: boolean; leased?: boolean } = {}) => {
      const id = randomUUID();
      await owner.query(
        `INSERT INTO connections (id, household_id, owner_member_id, provider, provider_item_id,
           status, next_sync_at, disconnect_requested, lease_until)
         VALUES ($1, $2, $3, 'plaid', gen_random_uuid()::text, $4, now() - interval '1 minute', $5,
                 CASE WHEN $6 THEN now() + interval '10 minutes' END)`,
        [id, H, people.a.member, status, opts.requested ?? false, opts.leased ?? true],
      );
      return id;
    };
    const finish = (q: pg.Client, id: string, outcome: string, ...rest: (string | null)[]) =>
      q.query(`SELECT fiscus_finish_connection_job($1, $2, $3::interval, $4, $5) AS found`, [
        id,
        outcome,
        rest[0] ?? '1 hour',
        rest[1] ?? null,
        rest[2] ?? null,
      ]);
    const row = async (id: string) =>
      (
        await owner.query(
          `SELECT status, last_error_code, consecutive_failures,
                  first_failed_at IS NOT NULL AS failing, last_synced_at IS NOT NULL AS synced,
                  lease_until IS NOT NULL AS leased,
                  round(extract(epoch FROM next_sync_at - now()) / 60) AS next_in_minutes
           FROM connections WHERE id = $1`,
          [id],
        )
      ).rows[0];

    it('refuses the app role, in any context', async () => {
      const id = await insert('ok');
      for (const ctx of [{}, { household: H, system: true }, member(people.a)]) {
        expect(await error(() => as(app, ctx, (q) => finish(q, id, 'synced')))).toMatch(
          /is the worker's/,
        );
      }
      expect(await row(id)).toMatchObject({ leased: true, synced: false });
    });

    it('records failures, then clears them on success', async () => {
      const id = await insert('ok');
      expect((await finish(worker, id, 'failed', '1 minute', 'error', 'ITEM_ERROR')).rows).toEqual([
        { found: true },
      ]);
      expect(await row(id)).toMatchObject({
        status: 'error',
        last_error_code: 'ITEM_ERROR',
        consecutive_failures: 1,
        failing: true,
        leased: false,
        next_in_minutes: '1',
      });
      // Not leased any more: nothing to finish.
      expect((await finish(worker, id, 'synced')).rows).toEqual([{ found: false }]);
      await owner.query(`UPDATE connections SET lease_until = now() WHERE id = $1`, [id]);
      await finish(worker, id, 'synced', '4 hours');
      expect(await row(id)).toMatchObject({
        status: 'ok',
        last_error_code: null,
        consecutive_failures: 0,
        failing: false,
        synced: true,
        next_in_minutes: '240',
      });
    });

    it('takes codes, never messages, and only error or login_required', async () => {
      const id = await insert('ok');
      expect(
        await error(() => finish(worker, id, 'failed', '1 minute', 'error', 'Bank said: no')),
      ).toMatch(/needs an error code/);
      expect(await error(() => finish(worker, id, 'failed', '1 minute', 'ok', 'X'))).toMatch(
        /error or login_required/,
      );
      expect(await error(() => finish(worker, id, 'deleted'))).toMatch(/unknown outcome/);
      await finish(worker, id, 'failed', '1 minute', 'login_required', 'ITEM_LOGIN_REQUIRED');
      expect(await row(id)).toMatchObject({ status: 'login_required' });
    });

    it('keeps a disconnected connection disconnected, and due while the provider is owed', async () => {
      const id = await insert('disconnected', { requested: true });
      await finish(worker, id, 'failed', '5 minutes', 'error', 'provider_unavailable');
      expect(await row(id)).toMatchObject({ status: 'disconnected', next_in_minutes: '5' });
      // A sync that finished after it was disconnected leaves it due now.
      await owner.query(`UPDATE connections SET lease_until = now() WHERE id = $1`, [id]);
      await finish(worker, id, 'synced', '4 hours');
      expect(await row(id)).toMatchObject({ status: 'disconnected', next_in_minutes: '0' });
      // Not done while the removal is still owed.
      await owner.query(`UPDATE connections SET lease_until = now() WHERE id = $1`, [id]);
      expect((await finish(worker, id, 'done')).rows).toEqual([{ found: false }]);
      await owner.query(`UPDATE connections SET disconnect_requested = false WHERE id = $1`, [id]);
      expect((await finish(worker, id, 'done')).rows).toEqual([{ found: true }]);
      expect(await row(id)).toMatchObject({ next_in_minutes: null, leased: false });
    });

    it('releases a lease, leaving it due', async () => {
      const id = await insert('ok');
      await finish(worker, id, 'released');
      expect(await row(id)).toMatchObject({ leased: false, next_in_minutes: '-1' });
    });
  });

  it('runs the writing functions as a role that can change only what they need', async () => {
    const { rows: owners } = await owner.query(`
      SELECT p.proname, r.rolname FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname IN ('fiscus_create_household', 'fiscus_join_household', 'fiscus_reassign_category',
                          'fiscus_set_instance_setting', 'fiscus_claim_due_connections',
                          'fiscus_disconnect_connection', 'fiscus_finish_connection_job',
                          'fiscus_unrouted_notifications', 'fiscus_claim_notification_deliveries',
                          'fiscus_notification_households',
                          'fiscus_households_with_new_transactions',
                          'fiscus_consent_request_households',
                          'fiscus_ownership_claim_households',
                          'fiscus_clear_owner_reviewer', 'fiscus_clear_member_reviewer',
                          'fiscus_find_plaid_item', 'fiscus_plaid_webhook_key_set',
                          'fiscus_queue_plaid_webhook', 'fiscus_record_plaid_webhook',
                          'fiscus_plaid_webhook_moves', 'fiscus_unrelax_connections',
                          'fiscus_claim_member_moves')
      ORDER BY 1`);
    expect(owners.map((o) => o.rolname)).toEqual(Array(22).fill('fiscus_steward'));
    const { rows } = await owner.query(`
      SELECT t, p FROM unnest(ARRAY['households', 'household_members', 'invites', 'transactions',
                                    'categories', 'household_keys', 'audit_events', 'users',
                                    'instance_settings', 'accounts', 'connections',
                                    'connection_secrets', 'budget_amounts',
                                    'budget_categories', 'notifications',
                                    'notification_deliveries', 'plaid_webhook_stats']) t,
                       unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege('fiscus_steward', t, p)`);
    // A category merging into another adds its budget amounts into the other's (0065).
    expect(rows.map((r) => `${r.p} ${r.t}`).sort()).toEqual(
      [
        'INSERT budget_amounts',
        'INSERT budget_categories',
        'INSERT household_members',
        'INSERT households',
        'INSERT instance_settings',
        // Webhook counts: a bucket per hour, those older than 8 days let go (#84).
        'INSERT plaid_webhook_stats',
        'DELETE plaid_webhook_stats',
      ].sort(),
    );
    const { rows: columns } = await owner.query(`
      SELECT table_name || '.' || column_name AS c FROM information_schema.column_privileges
      WHERE grantee = 'fiscus_steward' AND privilege_type = 'UPDATE' ORDER BY 1`);
    expect(columns.map((r) => r.c)).toEqual([
      'accounts.connection_id',
      // A reviewer who loses the account, or leaves, stops reviewing it (0083).
      'accounts.reviewer_member_id',
      'accounts.updated_at',
      // A merged category's allowances follow it (0106).
      'allowances.category_id',
      'budget_amounts.amount_minor',
      'budget_amounts.updated_at',
      'budget_amounts.version',
      // A merged category's moves follow it (0086).
      'budget_moves.from_category_id',
      'budget_moves.to_category_id',
      // A merged category's template amounts add into the other's (0108).
      'budget_templates.amounts',
      'budget_templates.updated_at',
      // What a verified webhook asks for (#84).
      'connections.check_requested_at',
      'connections.consecutive_failures',
      'connections.disconnect_requested',
      'connections.first_failed_at',
      'connections.last_error_code',
      'connections.last_synced_at',
      'connections.lease_until',
      'connections.next_sync_at',
      'connections.status',
      'connections.sync_requested_at',
      'connections.updated_at',
      'connections.webhook_enabled',
      // Spending from a goal lowers its claims, and gives them back (0124).
      'goal_claims.amount_minor',
      'goal_claims.percent_bps',
      'goal_claims.updated_at',
      'goal_spends.covered_minor',
      'instance_settings.updated_at',
      'instance_settings.updated_by_user_id',
      'instance_settings.value',
      'invites.accepted_at',
      'invites.accepted_by_user_id',
      // Claiming a move leases it (0121).
      'member_moves.lease_until',
      // Claiming a delivery leases it (0079).
      'notification_deliveries.lease_until',
      'notification_deliveries.updated_at',
      'plaid_webhook_stats.count',
      'plaid_webhook_stats.last_at',
      // A day's price fetched again replaces it (0137, #143).
      'prices.close',
      'prices.currency',
      'prices.fetched_at',
      'prices.provider',
      // Who looks after a bill: handed over, or passed on when someone leaves (0077).
      'recurring_series.responsible_member_id',
      'recurring_series.updated_at',
      'recurring_series.version',
      'rules.actions',
      'rules.conditions',
      'rules.updated_at',
      'rules.version',
      // The symbol directory, reloaded weekly and from Finnhub's finds (0142, #142).
      'symbol_directory.kind',
      'symbol_directory.name',
      'symbol_directory.source',
      'symbol_directory.updated_at',
      'transactions.category_id',
      'transactions.updated_at',
      'transactions.version',
    ]);
  });
});
