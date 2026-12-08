// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto } from '@fiscus/crypto';
import {
  type Database,
  enqueueNotification,
  householdMembers,
  households,
  instanceSettings,
  ownershipGrants,
  systemContext,
  withContext,
} from '@fiscus/db';
import { describeError } from '@fiscus/env';
import { type Actor, guardActivity } from '@fiscus/ledger';
import { instanceSettingValue } from '@fiscus/shared';
import { Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { appLink } from './rules/member.js';

// Admin ownership recovery (#268, ADR 0012 §Departures item 7, ADM-04). The admin records a grant;
// the worker applies it, in the household's context, in one transaction: the member becomes an
// owner too (nobody is demoted), the household's activity records it as the admin's with the
// reason, and every member is told. If the member left, became an owner already, or the setting
// was turned off since, it isn't applied, and the grant says why.

export class OwnershipGrants {
  readonly #db: Database;
  readonly #crypto: FieldCrypto;
  readonly #logger: Pick<Logger, 'log' | 'warn' | 'error'>;

  constructor(db: Database, crypto: FieldCrypto, logger?: Pick<Logger, 'log' | 'warn' | 'error'>) {
    this.#db = db;
    this.#crypto = crypto;
    this.#logger = logger ?? new Logger('OwnershipGrants');
  }

  /** Applies every grant waiting. Returns how many made someone an owner. */
  async pass(): Promise<number> {
    const { rows } = await this.#db.execute<{ grant_id: string; household_id: string }>(
      sql`SELECT grant_id, household_id FROM fiscus_pending_ownership_grants()`,
    );
    let granted = 0;
    for (const r of rows) {
      try {
        if (await this.apply(r.household_id, r.grant_id)) granted++;
      } catch (error) {
        this.#logger.error(`Ownership grant ${r.grant_id} failed: ${describeError(error)}`);
      }
    }
    return granted;
  }

  async apply(householdId: string, grantId: string): Promise<boolean> {
    return withContext(this.#db, systemContext(householdId), async (tx) => {
      const [g] = await tx
        .select()
        .from(ownershipGrants)
        .where(and(eq(ownershipGrants.id, grantId), isNull(ownershipGrants.appliedAt)))
        .for('update');
      if (!g) return false;
      // The admin's doing, in the household's activity, though the worker carries it out.
      const admin: Actor = { kind: 'instance_admin', userId: g.grantedByUserId, memberId: null };
      return guardActivity(tx, householdId, admin, this.#crypto, async (tx, activity) => {
        const [setting] = await tx
          .select({ value: instanceSettings.value })
          .from(instanceSettings)
          .where(eq(instanceSettings.key, 'admin.ownershipRecovery'));
        const [m] = await tx
          .select()
          .from(householdMembers)
          .where(eq(householdMembers.id, g.memberId));
        const outcome = !instanceSettingValue('admin.ownershipRecovery', setting?.value)
          ? 'recovery_off'
          : !m || m.leftAt !== null || m.userId === null
            ? 'not_member'
            : m.role === 'owner'
              ? 'already_owner'
              : 'granted';
        if (outcome === 'granted') {
          await tx
            .update(householdMembers)
            .set({ role: 'owner' })
            .where(eq(householdMembers.id, g.memberId));
        }
        await tx
          .update(ownershipGrants)
          .set({ appliedAt: new Date(), outcome })
          .where(eq(ownershipGrants.id, grantId));
        await activity.record({
          action:
            outcome === 'granted' ? 'member.ownership_granted' : 'member.ownership_not_granted',
          targetType: 'household_member',
          targetId: g.memberId,
          metadata: { reason: g.reason, outcome },
        });
        if (outcome !== 'granted') return false;
        const [h] = await tx
          .select({ name: households.name })
          .from(households)
          .where(eq(households.id, householdId));
        const everyone = await tx
          .select({ id: householdMembers.id })
          .from(householdMembers)
          .where(
            and(eq(householdMembers.householdId, householdId), isNull(householdMembers.leftAt)),
          );
        for (const p of everyone) {
          const you = p.id === g.memberId;
          await enqueueNotification(tx, {
            householdId,
            memberId: p.id,
            kind: 'ownership_granted',
            dedupeKey: `ownership_granted:${grantId}`,
            title: you
              ? `You’re now an owner of ${h?.name ?? 'your household'}`
              : `${m!.displayName} is now an owner of ${h?.name ?? 'your household'}`,
            body: `The server’s admin made ${you ? 'you' : m!.displayName} an owner, after checking who they are outside Fiscus. Their reason: “${g.reason}”. Nobody else’s role changed. It’s in the household’s activity.`,
            summary: 'The server’s admin made someone in your household an owner.',
            link: appLink(householdId, 'settings/members'),
          });
        }
        return true;
      });
    });
  }
}
