// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from './client.js';
import { startMaintenance } from './maintenance.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

/**
 * The read-only copy a departure takes (#257, D38, migrations 0126–0127): only its person sees it,
 * it's made only with their own move, and nobody changes it or what's on it through the api or the
 * worker. The move job (fiscus_maintenance) fills it; deleting the copy takes everything with it.
 */

const H = randomUUID();
const sam = { user: randomUUID(), member: randomUUID() };
const ada = { user: randomUUID(), member: randomUUID() };
const MOVE = randomUUID();
const COPY = randomUUID();
const ACCOUNT = randomUUID();
const TXN = randomUUID();
const CAT = randomUUID();
const CAT2 = randomUUID();
const TAG = randomUUID();

describe('history copies', () => {
  let tdb: TestDatabase;
  let owner: pg.Client;
  let app: pg.Client;
  let worker: pg.Client;
  let workerDb: DbHandle;

  async function as<T>(
    q: pg.Client,
    ctx: { member?: string; user?: string; system?: boolean },
    fn: (q: pg.Client) => Promise<T>,
    commit = false,
  ): Promise<T> {
    await q.query('BEGIN');
    try {
      await q.query(
        `SELECT set_config('app.household_id', $1, true), set_config('app.member_id', $2, true),
                set_config('app.user_id', $3, true), set_config('app.system', $4, true)`,
        [H, ctx.member ?? '', ctx.user ?? '', ctx.system ? 'on' : 'off'],
      );
      const out = await fn(q);
      await q.query(commit ? 'COMMIT' : 'ROLLBACK');
      return out;
    } catch (err) {
      await q.query('ROLLBACK');
      throw err;
    }
  }
  const error = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return undefined;
    } catch (err) {
      return (err as { constraint?: string; message: string }).constraint ?? (err as Error).message;
    }
  };
  const asSam = { member: sam.member, user: sam.user };
  const asAda = { member: ada.member, user: ada.user };

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    app = new pg.Client({ connectionString: tdb.appUrl });
    worker = new pg.Client({ connectionString: tdb.workerUrl });
    await Promise.all([owner.connect(), app.connect(), worker.connect()]);
    workerDb = createDb(tdb.workerUrl, { max: 2 });
    await owner.query(
      `INSERT INTO users (id, email, display_name) VALUES ('${sam.user}', 'sam@copy.test', 'Sam'),
         ('${ada.user}', 'ada@copy.test', 'Ada');
       INSERT INTO households (id, name, base_currency, timezone) VALUES ('${H}', 'Sam''s', 'USD', 'UTC');
       INSERT INTO household_members (id, household_id, user_id, role, display_name, color) VALUES
         ('${sam.member}', '${H}', '${sam.user}', 'owner', 'Sam', '#111111'),
         ('${ada.member}', '${H}', '${ada.user}', 'member', 'Ada', '#222222');
       INSERT INTO category_groups (id, household_id, name, kind, sort_order)
         VALUES ('${CAT}', '${H}', 'Food', 'flexible', 1);
       INSERT INTO categories (id, household_id, group_id, name, sort_order) VALUES
         ('${CAT}', '${H}', '${CAT}', 'Groceries', 1), ('${CAT2}', '${H}', '${CAT}', 'Food', 2);
       INSERT INTO tags (id, household_id, name, color) VALUES ('${TAG}', '${H}', 'Trip', '#333333');
       INSERT INTO member_moves (id, household_id, member_id, from_household_id, from_member_id)
         VALUES ('${MOVE}', '${H}', '${sam.member}', '${randomUUID()}', '${randomUUID()}');`,
    );
    // The api makes the copy, as its person, with their move.
    await as(
      app,
      asSam,
      (q) =>
        q.query(
          `INSERT INTO history_copies (id, household_id, member_id, move_id, from_household_name, as_of, statement)
           VALUES ($1, $2, $3, $4, 'The Riveras', '2026-12-01', '{}')`,
          [COPY, H, sam.member, MOVE],
        ),
      true,
    );
    // The move job fills it: an account and a transaction on it.
    await owner.query(
      `BEGIN;
       INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode,
         include_in_net_worth, closed_at, history_copy_id)
         VALUES ('${ACCOUNT}', '${H}', 'Joint checking', 'depository', 'USD', 'private',
           'transactions', false, now(), '${COPY}');
       INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
         VALUES ('${ACCOUNT}', '${sam.member}', '${H}', 10000);
       INSERT INTO transactions (id, household_id, account_id, amount_minor, currency,
         authorized_date, original_description, display_name, category_id, source, excluded)
         VALUES ('${TXN}', '${H}', '${ACCOUNT}', -1200, 'USD', '2026-11-20', 'GROCER', 'Grocer',
           '${CAT}', 'manual', true);
       COMMIT;`,
    );
  }, 120_000);

  afterAll(async () => {
    await Promise.all([owner?.end(), app?.end(), worker?.end(), workerDb?.close()]);
    await tdb?.stop();
  });

  it('shows a copy only to its person, and makes one only with their own move', async () => {
    await as(app, asSam, async (q) => {
      expect((await q.query('SELECT 1 FROM history_copies')).rowCount).toBe(1);
      expect((await q.query('SELECT 1 FROM transactions')).rowCount).toBe(1);
    });
    await as(app, asAda, async (q) => {
      expect((await q.query('SELECT 1 FROM history_copies')).rowCount).toBe(0);
      expect((await q.query('SELECT 1 FROM accounts')).rowCount).toBe(0);
    });
    // Without a move of their own that hasn't begun: refused.
    for (const [ctx, move] of [
      [asAda, MOVE],
      [asSam, randomUUID()],
    ] as const) {
      expect(
        await as(app, ctx, (q) =>
          error(() =>
            q.query(
              `INSERT INTO history_copies (id, household_id, member_id, move_id, from_household_name, as_of, statement)
               VALUES (gen_random_uuid(), $1, $2, $3, 'X', '2026-12-01', '{}')`,
              [H, ctx.member, move],
            ),
          ),
        ),
      ).toMatch(/row-level/);
    }
  });

  it('refuses every change to it or what’s on it from the api, its person included', async () => {
    const tries = [
      `UPDATE accounts SET name = 'Mine now' WHERE id = '${ACCOUNT}'`,
      `UPDATE accounts SET closed_at = NULL WHERE id = '${ACCOUNT}'`,
      `DELETE FROM accounts WHERE id = '${ACCOUNT}'`,
      `UPDATE transactions SET category_id = '${CAT2}' WHERE id = '${TXN}'`,
      `UPDATE transactions SET excluded = false WHERE id = '${TXN}'`,
      `DELETE FROM transactions WHERE id = '${TXN}'`,
      `INSERT INTO transactions (id, household_id, account_id, amount_minor, currency, authorized_date,
         original_description, display_name, source)
         VALUES (gen_random_uuid(), '${H}', '${ACCOUNT}', -1, 'USD', '2026-11-21', 'X', 'X', 'manual')`,
      `INSERT INTO transaction_tags (transaction_id, tag_id, household_id) VALUES ('${TXN}', '${TAG}', '${H}')`,
      `INSERT INTO balance_snapshots (account_id, as_of, household_id, balance_minor, source)
         VALUES ('${ACCOUNT}', '2026-11-30', '${H}', 5, 'manual')`,
      `UPDATE account_owners SET share_bps = 10000 WHERE account_id = '${ACCOUNT}'`,
    ];
    for (const q of tries) {
      expect(await as(app, asSam, (c) => error(() => c.query(q))), q).toBe(
        'history_copy_read_only',
      );
    }
    // Nor can an account become one.
    expect(
      await as(app, asSam, (c) =>
        error(() =>
          c.query(
            `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode, history_copy_id)
             VALUES (gen_random_uuid(), $1, 'Fake', 'depository', 'USD', 'private', 'transactions', $2)`,
            [H, COPY],
          ),
        ),
      ),
    ).toBe('history_copy_read_only');
  });

  it('refuses the worker too, and lets the move job write it', async () => {
    expect(
      await as(worker, { system: true }, (c) =>
        error(() => c.query(`UPDATE transactions SET display_name = 'X' WHERE id = '${TXN}'`)),
      ),
    ).toBe('history_copy_read_only');
    const session = await startMaintenance(workerDb.db, { job: 'member-move', reason: 'test' });
    await session.transaction(async (tx) => {
      const r = await tx.execute(
        sql`UPDATE transactions SET display_name = display_name WHERE id = ${TXN}`,
      );
      expect(r.rowCount).toBe(1);
    });
  });

  it('keeps a copy’s transactions on a category that exists when one is merged into another', async () => {
    await as(
      app,
      asSam,
      async (q) => {
        await q.query('SELECT fiscus_reassign_category($1, $2)', [CAT, CAT2]);
        const { rows } = await q.query('SELECT category_id FROM transactions WHERE id = $1', [TXN]);
        expect(rows).toEqual([{ category_id: CAT2 }]);
      },
      false,
    );
  });

  it('lets its person delete the whole copy, and only them', async () => {
    await as(app, asAda, async (q) =>
      expect((await q.query('DELETE FROM history_copies')).rowCount).toBe(0),
    );
    await as(
      app,
      asSam,
      async (q) => {
        expect((await q.query('DELETE FROM history_copies WHERE id = $1', [COPY])).rowCount).toBe(
          1,
        );
      },
      true,
    );
    const { rows } = await owner.query(
      `SELECT (SELECT count(*)::int FROM accounts WHERE id = $1) AS accounts,
              (SELECT count(*)::int FROM transactions WHERE id = $2) AS transactions`,
      [ACCOUNT, TXN],
    );
    expect(rows).toEqual([{ accounts: 0, transactions: 0 }]);
  });
});
