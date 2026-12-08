// SPDX-License-Identifier: AGPL-3.0-or-later
import { startTestDatabase, type TestDatabase } from '@fiscus/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SetupService } from '../auth/setup.service.js';
import { createTestApp, TestClient } from '../testing/test-app.js';

/** Server → Prices (#143, ADM-05): the provider and its key, which is never shown or logged. */
describe('admin prices', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;
  let owner: pg.Client;
  let admin: TestClient;
  let ann: TestClient;
  const KEY = 'finnhub-secret-key-123';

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
    await admin.post('/api/v1/auth/setup', {
      email: 'admin@prices.test',
      password: 'admin prices Password1!',
      displayName: 'Admin',
      setupToken,
    });
    ann = new TestClient(app);
    await ann.post('/api/v1/auth/signup', {
      email: 'ann@prices.test',
      password: 'ann prices Password1!',
      displayName: 'Ann',
    });
  }, 180_000);

  afterAll(async () => {
    await Promise.all([app?.close(), owner?.end()]);
    await tdb?.stop();
  });

  it('starts with none: prices are entered by hand', async () => {
    expect((await admin.get('/api/v1/admin/prices')).body.data).toEqual({
      provider: null,
      keyUnreadable: false,
      lastFetchedAt: null,
    });
    expect((await ann.get('/api/v1/admin/prices')).status).toBe(403);
  });

  it('saves a provider with its key encrypted, never shown or logged, and removes it', async () => {
    const res = await admin.request('PUT', '/api/v1/admin/prices', {
      provider: 'finnhub',
      apiKey: KEY,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ provider: 'finnhub', keyUnreadable: false });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    const stored = await owner.query(
      `SELECT value::text AS v FROM instance_settings WHERE key = 'prices.provider'`,
    );
    expect(stored.rows[0].v).not.toContain(KEY);
    const log = await owner.query(
      `SELECT metadata::text AS m FROM audit_events WHERE action LIKE 'admin.price%'`,
    );
    expect(log.rows.map((r) => r.m).join()).not.toContain(KEY);
    expect((await admin.delete('/api/v1/admin/prices')).status).toBe(204);
    expect((await admin.get('/api/v1/admin/prices')).body.data.provider).toBeNull();
  });
});
