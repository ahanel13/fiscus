// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHarness, type WorkerHarness } from '../testing/harness.js';
import { OwnershipGrants } from './ownership-grants.js';

// Admin ownership recovery (#268, ADM-04): the worker applies the admin's grant, in the
// household's activity as the admin's, and tells every member; or says why it couldn't.
describe('ownership grants (worker)', () => {
  let h: WorkerHarness;
  let grants: OwnershipGrants;
  let adminUser: string;

  beforeAll(async () => {
    h = await startWorkerHarness();
    grants = new OwnershipGrants(h.worker.db, h.crypto, {
      log: () => {},
      warn: () => {},
      error: () => {},
    });
    const { rows } = await h.owner.query(`SELECT user_id FROM household_members WHERE id = $1`, [
      h.memberId,
    ]);
    adminUser = rows[0].user_id;
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  const setting = (on: boolean) =>
    h.owner.query(
      `INSERT INTO instance_settings (key, value) VALUES ('admin.ownershipRecovery', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(on)],
    );
  const grant = async (householdId: string, memberId: string) => {
    const id = randomUUID();
    await h.owner.query(
      `INSERT INTO ownership_grants (id, household_id, member_id, granted_by_user_id, reason)
       VALUES ($1, $2, $3, $4, 'Checked their ID by video call')`,
      [id, householdId, memberId, adminUser],
    );
    return id;
  };
  const q = async (text: string, values: unknown[] = []) =>
    (await h.owner.query(text, values)).rows;

  it('makes them an owner too, as the admin’s doing, and tells everyone', async () => {
    await setting(true);
    const { householdId, memberId: ada } = await h.household();
    const sam = await h.member(householdId, 'Sam', 'member');
    const id = await grant(householdId, sam);
    expect(await grants.pass()).toBe(1);
    expect(
      await q('SELECT id, role FROM household_members WHERE household_id = $1 ORDER BY role', [
        householdId,
      ]),
    ).toEqual(
      expect.arrayContaining([
        { id: ada, role: 'owner' },
        { id: sam, role: 'owner' },
      ]),
    );
    expect(await q('SELECT outcome FROM ownership_grants WHERE id = $1', [id])).toEqual([
      { outcome: 'granted' },
    ]);
    expect(
      await q(
        `SELECT actor_kind, actor_user_id FROM audit_events
         WHERE household_id = $1 AND action = 'member.ownership_granted'`,
        [householdId],
      ),
    ).toEqual([{ actor_kind: 'instance_admin', actor_user_id: adminUser }]);
    const told = await q(
      `SELECT member_id FROM notifications WHERE kind = 'ownership_granted' AND household_id = $1`,
      [householdId],
    );
    expect(told.map((r) => r.member_id).sort()).toEqual([ada, sam].sort());
    expect(await grants.pass()).toBe(0);
  });

  it('doesn’t apply one once the setting is off, and says why', async () => {
    const { householdId } = await h.household();
    const sam = await h.member(householdId, 'Sam', 'member');
    const id = await grant(householdId, sam);
    await setting(false);
    expect(await grants.pass()).toBe(0);
    expect(await q('SELECT role FROM household_members WHERE id = $1', [sam])).toEqual([
      { role: 'member' },
    ]);
    expect(await q('SELECT outcome FROM ownership_grants WHERE id = $1', [id])).toEqual([
      { outcome: 'recovery_off' },
    ]);
  });
});
