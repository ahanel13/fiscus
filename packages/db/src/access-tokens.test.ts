// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './testing.js';

/**
 * Personal access tokens (#26, TOK-01–02, migrations 0128–0129): a member sees and revokes their
 * own, owners see and revoke everyone's, a viewer makes read tokens only, and revoking is the only
 * change. A token resolves by its hash only while it's live.
 */

const H = randomUUID();
const ann = { user: randomUUID(), member: randomUUID() }; // owner
const ben = { user: randomUUID(), member: randomUUID() }; // member
const vic = { user: randomUUID(), member: randomUUID() }; // viewer
const hash = (t: string) => createHash('sha256').update(t).digest();

describe('access tokens', () => {
  let tdb: TestDatabase;
  let owner: pg.Client;
  let app: pg.Client;

  async function as<T>(
    who: { user: string; member: string },
    fn: (q: pg.Client) => Promise<T>,
    commit = false,
  ): Promise<T> {
    await app.query('BEGIN');
    try {
      await app.query(
        `SELECT set_config('app.household_id', $1, true), set_config('app.member_id', $2, true),
                set_config('app.user_id', $3, true), set_config('app.system', 'off', true)`,
        [H, who.member, who.user],
      );
      const out = await fn(app);
      await app.query(commit ? 'COMMIT' : 'ROLLBACK');
      return out;
    } catch (err) {
      await app.query('ROLLBACK');
      throw err;
    }
  }
  const error = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return undefined;
    } catch (err) {
      return (err as Error).message;
    }
  };
  const make = (
    q: pg.Client,
    who: { user: string; member: string },
    token: string,
    scope = 'read',
  ) =>
    q.query(
      `INSERT INTO access_tokens (id, household_id, member_id, user_id, name, scope, token_hash, prefix)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Laptop', $4, $5, 'fsc_x') RETURNING id`,
      [H, who.member, who.user, scope, hash(token)],
    );
  const resolve = (token: string) =>
    owner.query('SELECT * FROM fiscus_resolve_access_token($1)', [hash(token)]).then((r) => r.rows);

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    app = new pg.Client({ connectionString: tdb.appUrl });
    await Promise.all([owner.connect(), app.connect()]);
    await owner.query(
      `INSERT INTO users (id, email, display_name) VALUES ('${ann.user}', 'ann@t.test', 'Ann'),
         ('${ben.user}', 'ben@t.test', 'Ben'), ('${vic.user}', 'vic@t.test', 'Vic');
       INSERT INTO households (id, name, base_currency, timezone) VALUES ('${H}', 'Home', 'USD', 'UTC');
       INSERT INTO household_members (id, household_id, user_id, role, display_name, color) VALUES
         ('${ann.member}', '${H}', '${ann.user}', 'owner', 'Ann', '#111111'),
         ('${ben.member}', '${H}', '${ben.user}', 'member', 'Ben', '#222222'),
         ('${vic.member}', '${H}', '${vic.user}', 'viewer', 'Vic', '#333333');`,
    );
    await as(ann, (q) => make(q, ann, 'ann-token', 'write'), true);
    await as(ben, (q) => make(q, ben, 'ben-token', 'write'), true);
    await as(vic, (q) => make(q, vic, 'vic-token'), true);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([owner?.end(), app?.end()]);
    await tdb?.stop();
  });

  it('[TOK-01] shows members their own, and [TOK-02] owners everyone’s', async () => {
    const seen = (who: typeof ann) =>
      as(who, async (q) => (await q.query('SELECT member_id FROM access_tokens')).rowCount);
    expect(await seen(ben)).toBe(1);
    expect(await seen(vic)).toBe(1);
    expect(await seen(ann)).toBe(3);
  });

  it('[TOK-01/VIEW] lets a viewer make read tokens only, and nobody make one for someone else', async () => {
    expect(await as(vic, (q) => error(() => make(q, vic, 'v2', 'write')))).toMatch(/row-level/);
    expect(await as(ben, (q) => error(() => make(q, ann, 'b2')))).toMatch(/row-level/);
  });

  it('lets only revoking change a token, by its member or an owner', async () => {
    expect(
      await as(ben, (q) => error(() => q.query(`UPDATE access_tokens SET scope = 'read'`))),
    ).toMatch(/permission/);
    expect(
      await as(
        ben,
        async (q) =>
          (
            await q.query(
              `UPDATE access_tokens SET revoked_at = now(), revoked_by_member_id = $1
             WHERE member_id = $2`,
              [ben.member, vic.member],
            )
          ).rowCount,
      ),
    ).toBe(0);
    const n = await as(
      ann,
      async (q) =>
        (
          await q.query(
            `UPDATE access_tokens SET revoked_at = now(), revoked_by_member_id = $1
           WHERE member_id = $2`,
            [ann.member, vic.member],
          )
        ).rowCount,
    );
    expect(n).toBe(1);
  });

  it('resolves a live token by its hash, noting its use, and nothing else', async () => {
    expect(await resolve('ben-token')).toEqual([
      expect.objectContaining({
        member_id: ben.member,
        household_id: H,
        role: 'member',
        scope: 'write',
      }),
    ]);
    const { rows } = await owner.query(
      `SELECT last_used_at FROM access_tokens WHERE member_id = $1`,
      [ben.member],
    );
    expect(rows[0].last_used_at).not.toBeNull();
    expect(await resolve('nobody’s')).toEqual([]);
    await owner.query(
      `UPDATE access_tokens SET expires_at = now() - interval '1 minute' WHERE member_id = $1`,
      [ann.member],
    );
    expect(await resolve('ann-token')).toEqual([]);
    await owner.query(`UPDATE household_members SET left_at = now() WHERE id = $1`, [ben.member]);
    expect(await resolve('ben-token')).toEqual([]);
  });
});
