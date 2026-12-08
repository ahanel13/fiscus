// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SetupService } from '../auth/setup.service.js';
import { createTestApp, TestClient } from '../testing/test-app.js';

/**
 * Households as the admin sees them (ADM-03), and admin ownership recovery (#268, ADM-04): off by
 * default, a reason required, only for a current member with a login who isn't an owner. The
 * worker applies a grant (apps/worker ownership-grants).
 */
describe('admin households and ownership recovery', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let admin: TestClient;
  let ann: TestClient;
  let ben: TestClient;
  let hid = '';
  let benId = '';
  let annId = '';
  const grants = () => `/api/v1/admin/households/${hid}/ownership-grants`;
  const reason = 'Confirmed by phone with their ID; the owner moved away.';

  beforeAll(async () => {
    tdb = await startTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    app = await createTestApp(tdb.appUrl, { signupMode: 'open' });
    await vi.waitFor(async () =>
      expect((await owner.query('SELECT 1 FROM instance_setup')).rows).toHaveLength(1),
    );
    admin = new TestClient(app);
    const setupToken = await app.get(SetupService).issueToken();
    expect(
      (
        await admin.post('/api/v1/auth/setup', {
          email: 'admin@grant.test',
          password: 'admin grant Password1!',
          displayName: 'Admin',
          setupToken,
        })
      ).status,
    ).toBe(201);
    const signup = async (name: string) => {
      const c = new TestClient(app);
      await c.post('/api/v1/auth/signup', {
        email: `${name}@grant.test`,
        password: 'grant test Password1!',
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
    annId = created.body.data.you.memberId;
    const invite = await ann.post(`/api/v1/households/${hid}/invites`, {
      email: 'ben@grant.test',
      role: 'member',
    });
    const res = await ben.post('/api/v1/invites/accept', {
      token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get('token'),
    });
    benId = res.body.data.memberId;
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('shows the admin who’s in each household, never what’s in it', async () => {
    const res = await admin.get('/api/v1/admin/households');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const home = res.body.data.find((h: { id: string }) => h.id === hid);
    expect(home).toMatchObject({ name: 'Home', status: 'active', pendingGrant: null });
    expect(home.members).toEqual([
      { memberId: annId, displayName: 'ann', email: 'ann@grant.test', role: 'owner' },
      { memberId: benId, displayName: 'ben', email: 'ben@grant.test', role: 'member' },
    ]);
    expect((await ann.get('/api/v1/admin/households')).status).toBe(403);
  });

  it('refuses a grant while the setting is off (the default)', async () => {
    const res = await admin.post(grants(), { memberId: benId, reason });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('recovery_off');
  });

  it('refuses anyone but the admin, and a grant with no reason', async () => {
    expect(
      (await admin.request('PATCH', '/api/v1/admin/settings', { 'admin.ownershipRecovery': true }))
        .status,
    ).toBe(200);
    expect((await ann.post(grants(), { memberId: benId, reason })).status).toBe(403);
    expect((await admin.post(grants(), { memberId: benId, reason: 'because' })).status).toBe(422);
    // Already an owner.
    const already = await admin.post(grants(), { memberId: annId, reason });
    expect(already.status).toBe(422);
  });

  it('records a grant for the worker to apply, in the instance’s log, one at a time', async () => {
    const res = await admin.post(grants(), { memberId: benId, reason });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { rows } = await owner.query(
      `SELECT member_id, reason, applied_at FROM ownership_grants WHERE id = $1`,
      [res.body.data.grantId],
    );
    expect(rows[0]).toEqual({ member_id: benId, reason, applied_at: null });
    const listed = (await admin.get('/api/v1/admin/households')).body.data.find(
      (h: { id: string }) => h.id === hid,
    );
    expect(listed.pendingGrant).toEqual({ memberId: benId });
    expect((await admin.post(grants(), { memberId: benId, reason })).status).toBe(409);
    const log = await owner.query(
      `SELECT actor_kind FROM audit_events WHERE household_id IS NULL AND action = 'admin.ownership_granted'`,
    );
    expect(log.rows).toEqual([{ actor_kind: 'instance_admin' }]);
  });
});
