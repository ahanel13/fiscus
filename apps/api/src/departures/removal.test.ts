// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

const PASSWORD = 'removing Password1!';

/**
 * Removing a member (#266, HH-04, ADR 0012 §Departures items 0, 1 and 6): an owner sees what it
 * would do, as they see it, and the person removed gets the departure package moving out gives,
 * built as them. The move itself is the worker's (apps/worker move-out).
 */
describe('removing a member', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient; // owner
  let ben: TestClient; // member, removed
  let vic: TestClient; // viewer
  let hid: string;
  const ids: Record<string, string> = {};
  const member = (id: string, path: string) => `/api/v1/households/${hid}/members/${id}/${path}`;

  async function user(name: string) {
    const c = new TestClient(app);
    const res = await c.post('/api/v1/auth/signup', {
      email: `${name}@removing.test`,
      password: PASSWORD,
      displayName: name[0]!.toUpperCase() + name.slice(1),
    });
    expect(res.status).toBe(201);
    return c;
  }

  async function account(name: string, owners: string[], visibility: string) {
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

  const reauthenticated = (email: string, when: string) =>
    owner.query(
      `UPDATE sessions SET reauthenticated_at = ${when}
       WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
      [email],
    );

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    [ann, ben, vic] = await Promise.all([user('ann'), user('ben'), user('vic')]);
    const created = await ann.post('/api/v1/households', {
      name: 'Our Home',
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
        email: `${name}@removing.test`,
        role,
      });
      const token = new URLSearchParams(new URL(inv.body.data.url).hash.slice(1)).get('token');
      const res = await c.post('/api/v1/invites/accept', { token });
      expect(res.status).toBe(200);
      ids[name] = res.body.data.memberId;
    }
    ids.secret = await account('Ben’s secret savings', [ids.ben!], 'private');
    ids.checking = await account('Ben’s checking', [ids.ben!], 'full');
    ids.joint = await account('Joint', [ids.ben!, ids.ann!], 'full');
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('[HH-04/OWN] previews removing someone as the owner sees it, never what’s private to them', async () => {
    const res = await ann.get(member(ids.ben!, 'removal-preview'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const p = res.body.data;
    expect(p.member).toEqual({ id: ids.ben, displayName: 'Ben', hasLogin: true });
    expect(p.moving).toBe(false);
    expect(p.moves.accounts.map((a: { name: string }) => a.name)).toEqual(['Ben’s checking']);
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(p.stays.jointAccounts).toEqual([
      expect.objectContaining({
        id: ids.joint,
        owners: [{ memberId: ids.ann, displayName: 'Ann', shareBps: 10000 }],
      }),
    ]);
    expect(p.settleUp).toEqual([]);
  });

  it('[HH-04/MEM] [HH-04/VIEW] lets only owners preview or remove', async () => {
    for (const c of [ben, vic]) {
      expect((await c.get(member(ids.ann!, 'removal-preview'))).status).toBe(403);
      expect((await c.post(member(ids.ann!, 'removal'))).status).toBe(403);
    }
  });

  it('sends you to Move out to leave yourself', async () => {
    const res = await ann.post(member(ids.ann!, 'removal'));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('use_move_out');
  });

  it('needs a recent sign-in', async () => {
    await reauthenticated('ann@removing.test', `now() - interval '1 hour'`);
    const res = await ann.post(member(ids.ben!, 'removal'));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('reauth_required');
    await reauthenticated('ann@removing.test', 'now()');
  });

  it('[HH-04/OWN] removes them with their departure package: a household of their own, built as them', async () => {
    const res = await ann.post(member(ids.ben!, 'removal'));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { moveId } = res.body.data;

    const { rows: moves } = await owner.query(
      `SELECT household_id, from_member_id, removed_by_member_id, status FROM member_moves
       WHERE id = $1`,
      [moveId],
    );
    expect(moves[0]).toMatchObject({
      from_member_id: ids.ben,
      removed_by_member_id: ids.ann,
      status: 'pending',
    });
    const theirs = moves[0].household_id as string;

    // It's Ben's: he's its owner, sees the move, and has the copy of what he could see.
    const home = await ben.get(`/api/v1/households/${theirs}`);
    expect(home.body.data).toMatchObject({
      name: 'Ben’s household',
      baseCurrency: 'USD',
      you: { role: 'owner' },
    });
    expect((await ben.get(`/api/v1/households/${theirs}/move-in`)).body.data).toMatchObject({
      id: moveId,
      status: 'pending',
    });
    const copies = await ben.get(`/api/v1/households/${theirs}/history-copies`);
    expect(copies.body.data).toEqual([expect.objectContaining({ fromHouseholdName: 'Our Home' })]);
    // Ann sees none of it, only that she started removing him.
    expect((await ann.get(`/api/v1/households/${theirs}`)).status).toBe(404);
    const { rows: activity } = await owner.query(
      `SELECT action FROM audit_events WHERE household_id = $1 AND target_id = $2`,
      [hid, ids.ben],
    );
    expect(activity.map((r) => r.action)).toContain('member.removal_started');

    const again = await ann.get(member(ids.ben!, 'removal-preview'));
    expect(again.body.data.moving).toBe(true);
    const twice = await ann.post(member(ids.ben!, 'removal'));
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('already_moving');
  });

  it('refuses a removal that names someone who isn’t an owner (the database checks)', async () => {
    const client = new pg.Client({ connectionString: tdb.appUrl });
    await client.connect();
    try {
      const vicUser = await owner.query(`SELECT id FROM users WHERE email = 'vic@removing.test'`);
      await client.query('BEGIN');
      // A household of Vic's own, then a move out of Our Home "removed by" Ben, who isn't an owner.
      const theirs = randomUUID();
      await client.query(
        `SELECT set_config('app.household_id', $1, true), set_config('app.user_id', $2, true),
                set_config('app.member_id', '', true), set_config('app.system', 'off', true)`,
        [theirs, vicUser.rows[0].id],
      );
      const made = await client.query(
        `SELECT fiscus_create_household('Vic', 'USD', 'UTC', 'Vic', '#2f6fdb') AS member_id`,
      );
      await client.query(`SELECT set_config('app.member_id', $1, true)`, [made.rows[0].member_id]);
      await expect(
        client.query(
          `INSERT INTO member_moves (id, household_id, member_id, from_household_id, from_member_id,
             removed_by_member_id) VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), theirs, made.rows[0].member_id, hid, ids.vic, ids.ben],
        ),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });
});
