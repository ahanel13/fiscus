// SPDX-License-Identifier: AGPL-3.0-or-later
import { appendActivity, type DbHandle, userContext, withContext } from '@fiscus/db';
import { type AdminHousehold, adminHouseholdSchema } from '@fiscus/shared';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { violatedConstraint } from '../common/db-errors.js';
import { Problem } from '../common/problem.js';
import { DB } from '../database/database.module.js';

// Households, as the instance admin sees them (ADM-03), and admin ownership recovery (#268, ADR
// 0012 §Departures item 7, ADM-04). The database decides: fiscus_admin_households() shows only
// what ADM-03 allows, and fiscus_admin_grant_ownership() checks the admin and the setting. The
// worker applies a grant, in the household's activity, and tells everyone in it.

@Injectable()
export class AdminHouseholdsService {
  constructor(@Inject(DB) private readonly db: DbHandle) {}

  async list(adminUserId: string): Promise<AdminHousehold[]> {
    return withContext(this.db.db, userContext(adminUserId), async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        name: string;
        status: string;
        created_at: string | Date;
        members: AdminHousehold['members'];
        pending_member_id: string | null;
      }>(sql`SELECT * FROM fiscus_admin_households()`);
      return rows.map((r) =>
        adminHouseholdSchema.parse({
          id: r.id,
          name: r.name,
          status: r.status,
          createdAt: new Date(r.created_at).toISOString(),
          members: r.members,
          pendingGrant: r.pending_member_id ? { memberId: r.pending_member_id } : null,
        }),
      );
    });
  }

  /** ADM-04: records a grant; the worker makes them an owner within a minute or so. */
  async grant(
    adminUserId: string,
    householdId: string,
    memberId: string,
    reason: string,
    ip: string | null,
  ): Promise<{ grantId: string }> {
    return withContext(this.db.db, userContext(adminUserId), async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`SELECT fiscus_admin_grant_ownership(${householdId}, ${memberId}, ${reason}) AS id`,
      );
      const grantId = rows[0]!.id;
      // The instance's own log says an admin did it; the household's says so when it's applied.
      await appendActivity(tx, {
        actorKind: 'instance_admin',
        actorUserId: adminUserId,
        householdId: null,
        action: 'admin.ownership_granted',
        targetType: 'household',
        targetId: householdId,
        metadata: { memberId, grantId },
        ip,
      });
      return { grantId };
    }).catch((err: unknown) => {
      switch (violatedConstraint(err)) {
        case 'ownership_grants_recovery_off':
          throw new Problem(
            403,
            'recovery_off',
            'Admin ownership recovery is off',
            'Turn it on under Server first.',
          );
        case 'ownership_grants_member':
          throw new Problem(
            422,
            'cannot_grant',
            'Only a current member with a login, who isn’t an owner, can be made one',
          );
        case 'ownership_grants_pending':
          throw new Problem(
            409,
            'grant_pending',
            'A grant is already on its way for this household',
          );
      }
      throw err;
    });
  }
}
