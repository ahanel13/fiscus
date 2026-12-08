// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../testing/test-app.js';

const PASSWORD = 'protection Password1!';

/**
 * Departure protection (#258, HH-15, ADR 0012 §Departures item 3, D40): any adult member freezes
 * shared history before a day; the database refuses changes to it from anyone; it ends when the
 * departing members leave or every adult agrees.
 */
describe('departure protection', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let ann: TestClient; // owner
  let ben: TestClient; // member, departing
  let vic: TestClient; // viewer
  let hid: string;
  const ids: Record<string, string> = {};
  const base = () => `/api/v1/households/${hid}`;
  const protection = (path = '') => `${base()}/departure-protection${path}`;

  async function user(name: string) {
    const c = new TestClient(app);
    const res = await c.post('/api/v1/auth/signup', {
      email: `${name}@protect.test`,
      password: PASSWORD,
      displayName: name[0]!.toUpperCase() + name.slice(1),
    });
    expect(res.status).toBe(201);
    return c;
  }

  async function account(name: string, owners: string[]) {
    const id = randomUUID();
    await owner.query('BEGIN');
    await owner.query(
      `INSERT INTO accounts (id, household_id, name, type, currency, visibility, balance_mode)
       VALUES ($1, $2, $3, 'depository', 'USD', 'full', 'transactions')`,
      [id, hid, name],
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

  async function txn(accountId: string, date: string) {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO transactions (id, household_id, account_id, amount_minor, currency,
         authorized_date, original_description, display_name, source)
       VALUES ($1, $2, $3, -5000, 'USD', $4, 'Shop', 'Shop', 'manual')`,
      [id, hid, accountId, date],
    );
    return id;
  }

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
      const inv = await ann.post(`${base()}/invites`, { email: `${name}@protect.test`, role });
      const token = new URLSearchParams(new URL(inv.body.data.url).hash.slice(1)).get('token');
      const res = await c.post('/api/v1/invites/accept', { token });
      ids[name] = res.body.data.memberId;
    }
    ids.joint = await account('Joint', [ids.ann!, ids.ben!]);
    ids.annOwn = await account('Ann’s own', [ids.ann!]);
    ids.pastJoint = await txn(ids.joint!, '2026-10-01');
    ids.pastJoint2 = await txn(ids.joint!, '2026-10-02');
    ids.pastOwn = await txn(ids.annOwn!, '2026-10-01');
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('[HH-15/VIEW] lets no viewer turn it on', async () => {
    const res = await vic.post(protection(), {
      frozenBefore: '2026-11-01',
      departingMemberIds: [ids.ben],
    });
    expect(res.status).toBe(403);
    expect((await vic.get(protection())).body.data).toBeNull();
  });

  it('refuses a day still to come', async () => {
    const res = await ben.post(protection(), {
      frozenBefore: '2999-01-01',
      departingMemberIds: [ids.ben],
    });
    expect(res.status).toBe(422);
  });

  it('[HH-15/MEM] lets any adult member turn it on; everyone sees it', async () => {
    const res = await ben.post(protection(), {
      frozenBefore: '2026-11-01',
      departingMemberIds: [ids.ben],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({
      frozenBefore: '2026-11-01',
      startedBy: { memberId: ids.ben, displayName: 'Ben' },
      departing: [{ memberId: ids.ben }],
      agreed: [],
      canAgree: true,
    });
    expect((await vic.get(protection())).body.data).toMatchObject({ canAgree: false });
    const again = await ann.post(protection(), {
      frozenBefore: '2026-11-01',
      departingMemberIds: [ids.ben],
    });
    expect(again.status).toBe(409);
  });

  it('refuses changes to shared history before the day, from anyone, owners included', async () => {
    const del = await ann.delete(`${base()}/transactions/${ids.pastJoint}`);
    expect(del.status).toBe(409);
    expect(del.body.code).toBe('departure_protection');
    const attribute = await ann.request(
      'PUT',
      `${base()}/transactions/${ids.pastJoint}/attribution`,
      { attribution: [{ memberId: ids.ben }] },
    );
    expect(attribute.status).toBe(409);
    const split = await ann.request('PUT', `${base()}/transactions/${ids.pastJoint2}/splits`, {
      parts: [{ amountMinor: -2500 }, { amountMinor: -2500 }],
    });
    expect(split.status).toBe(409);
    const settle = await ann.post(`${base()}/shared-costs/settlements`, {
      memberId: ids.ben,
      direction: 'they_paid',
      amountMinor: 1000,
      date: '2026-10-15',
      kind: 'paid',
    });
    expect(settle.status).toBe(409);
    // Removing another co-owner: refused anyway (ACC-08, you remove only yourself).
    const owners = await ann.request('PUT', `${base()}/accounts/${ids.joint}/owners`, {
      owners: [{ memberId: ids.ann }],
    });
    expect(owners.status).toBe(403);
  });

  it('lets everything else carry on: what isn’t shared, and anything from the day on', async () => {
    expect((await ann.delete(`${base()}/transactions/${ids.pastOwn}`)).status).toBe(204);
    const recent = await txn(ids.joint!, '2026-11-05');
    expect((await ann.delete(`${base()}/transactions/${recent}`)).status).toBe(204);
    const settle = await ann.post(`${base()}/shared-costs/settlements`, {
      memberId: ids.ben,
      direction: 'they_paid',
      amountMinor: 1000,
      date: '2026-11-15',
      kind: 'paid',
    });
    expect(settle.status, JSON.stringify(settle.body)).toBe(201);
  });

  it('[HH-15/OWN] ends once every adult agrees, and history can change again', async () => {
    const first = await ann.post(protection('/agree-to-end'));
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({
      agreed: [{ memberId: ids.ann }],
      waitingFor: [{ memberId: ids.ben }],
      canAgree: false,
    });
    expect((await vic.post(protection('/agree-to-end'))).status).toBe(403);
    const last = await ben.post(protection('/agree-to-end'));
    expect(last.body.data).toBeNull();
    expect((await ann.get(protection())).body.data).toBeNull();
    expect((await ann.delete(`${base()}/transactions/${ids.pastJoint}`)).status).toBe(204);
    const { rows } = await owner.query(
      `SELECT action FROM audit_events WHERE household_id = $1 AND action LIKE 'departure_protection.%'
       ORDER BY seq`,
      [hid],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'departure_protection.started',
      'departure_protection.agreed_to_end',
      'departure_protection.agreed_to_end',
      'departure_protection.ended',
    ]);
  });

  it('ends when the departing members have left', async () => {
    const res = await ann.post(protection(), {
      frozenBefore: '2026-11-01',
      departingMemberIds: [ids.ben],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // As his move would: his share of the joint account passes on, then he leaves.
    await owner.query(
      `BEGIN;
       DELETE FROM account_owners WHERE member_id = '${ids.ben}';
       UPDATE account_owners SET share_bps = 10000 WHERE member_id = '${ids.ann}';
       COMMIT;`,
    );
    await owner.query('UPDATE household_members SET left_at = now() WHERE id = $1', [ids.ben]);
    expect((await ann.get(protection())).body.data).toBeNull();
    const { rows } = await owner.query(
      `SELECT close_reason FROM departure_protections WHERE household_id = $1 ORDER BY created_at`,
      [hid],
    );
    expect(rows.map((r) => r.close_reason)).toEqual(['agreed', 'departed']);
  });
});
