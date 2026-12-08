// SPDX-License-Identifier: AGPL-3.0-or-later
import { departureProtections, type Executor, householdMembers } from '@fiscus/db';
import type { DepartureProtection, StartDepartureProtection } from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { eq, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { violatedConstraint } from '../common/db-errors.js';
import { Problem, problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { type HouseholdActivity, HouseholdScope } from '../households/household-scope.js';

// Departure protection (#258, ADR 0012 §Departures item 3, HH-15, budgeting walkthrough D40). The
// database does the protecting (migration 0133): its triggers refuse changes to shared history
// before the day, from anyone, and its steps trigger checks who may start, agree and end it. This
// starts it, records each step in the household's activity, and closes it once it has ended.

type Row = typeof departureProtections.$inferSelect;
const notAdult = () => problems.forbidden('Only adult members turn on departure protection.');

@Injectable()
export class DepartureProtectionService {
  constructor(private readonly scope: HouseholdScope) {}

  /** HH-15: the protection in force, for everyone in the household; null when there's none. */
  async current(ctx: HouseholdContext): Promise<DepartureProtection | null> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await this.#open(tx, activity);
      return row ? this.#present(tx, ctx, row) : null;
    });
  }

  /** HH-15: any adult member, for current members leaving; one at a time. */
  async start(
    ctx: HouseholdContext,
    input: StartDepartureProtection,
  ): Promise<DepartureProtection> {
    if (ctx.role === 'viewer') throw notAdult();
    return this.scope
      .run(ctx, async (tx, activity) => {
        if (await this.#open(tx, activity)) {
          throw new Problem(409, 'already_protected', 'Departure protection is already on');
        }
        const [row] = await tx
          .insert(departureProtections)
          .values({
            id: uuidv7(),
            householdId: ctx.householdId,
            startedByMemberId: ctx.memberId,
            frozenBefore: input.frozenBefore,
            departingMemberIds: input.departingMemberIds,
          })
          .returning();
        await activity.record({
          action: 'departure_protection.started',
          targetType: 'departure_protection',
          targetId: row!.id,
          metadata: {
            frozenBefore: input.frozenBefore,
            departing: input.departingMemberIds.length,
          },
        });
        return this.#present(tx, ctx, row!);
      })
      .catch((err: unknown) => {
        const c = violatedConstraint(err);
        if (c === 'departure_protections_frozen_before') {
          throw new Problem(422, 'future_date', 'Choose today or a day before it');
        }
        if (c === 'departure_protections_departing_members') {
          throw new Problem(422, 'not_a_member', 'Everyone leaving must be a member now');
        }
        if (c === 'departure_protections_open') {
          throw new Problem(409, 'already_protected', 'Departure protection is already on');
        }
        throw err;
      });
  }

  /** HH-15: an adult agrees to end it; once every adult has, it ends. */
  async agree(ctx: HouseholdContext): Promise<DepartureProtection | null> {
    if (ctx.role === 'viewer') throw notAdult();
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await this.#open(tx, activity);
      if (!row) throw problems.notFound();
      if (row.agreedMemberIds.includes(ctx.memberId)) return this.#present(tx, ctx, row);
      const [agreed] = await tx
        .update(departureProtections)
        .set({
          agreedMemberIds: sql`array_append(${departureProtections.agreedMemberIds}, ${ctx.memberId}::uuid)`,
        })
        .where(eq(departureProtections.id, row.id))
        .returning();
      await activity.record({
        action: 'departure_protection.agreed_to_end',
        targetType: 'departure_protection',
        targetId: row.id,
      });
      const still = await this.#open(tx, activity);
      return still ? this.#present(tx, ctx, agreed!) : null;
    });
  }

  /**
   * The open protection, if it's still protecting. One that has ended (its departing members left,
   * every adult agreed, or its 90 days are up) is closed here, with why, in the household's activity.
   */
  async #open(tx: Executor, activity: HouseholdActivity): Promise<Row | null> {
    const [row] = await tx
      .select()
      .from(departureProtections)
      .where(isNull(departureProtections.closedAt));
    if (!row) return null;
    const { rows } = await tx.execute<{ frozen: string | null; reason: string }>(sql`
      SELECT fiscus_frozen_before(p.household_id) AS frozen,
        CASE
          WHEN p.ends_at <= now() THEN 'expired'
          WHEN NOT EXISTS (SELECT 1 FROM household_members m
                           WHERE m.household_id = p.household_id
                             AND m.id = ANY (p.departing_member_ids) AND m.left_at IS NULL)
            THEN 'departed'
          ELSE 'agreed'
        END AS reason
      FROM departure_protections p WHERE p.id = ${row.id}`);
    if (rows[0]?.frozen) return row;
    const reason = rows[0]!.reason!;
    await tx
      .update(departureProtections)
      .set({ closedAt: new Date(), closeReason: reason })
      .where(eq(departureProtections.id, row.id));
    await activity.record({
      action: 'departure_protection.ended',
      targetType: 'departure_protection',
      targetId: row.id,
      metadata: { reason },
    });
    return null;
  }

  async #present(tx: Executor, ctx: HouseholdContext, row: Row): Promise<DepartureProtection> {
    const members = await tx
      .select({
        id: householdMembers.id,
        displayName: householdMembers.displayName,
        role: householdMembers.role,
        userId: householdMembers.userId,
        leftAt: householdMembers.leftAt,
      })
      .from(householdMembers)
      .where(eq(householdMembers.householdId, ctx.householdId));
    const name = (id: string) => ({
      memberId: id,
      displayName: members.find((m) => m.id === id)?.displayName ?? '',
    });
    const adults = members
      .filter((m) => m.leftAt === null && m.role !== 'viewer' && m.userId !== null)
      .map((m) => m.id);
    return {
      id: row.id,
      frozenBefore: row.frozenBefore,
      startedBy: name(row.startedByMemberId),
      startedAt: row.createdAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      departing: row.departingMemberIds.map(name),
      agreed: row.agreedMemberIds.map(name),
      waitingFor: adults.filter((id) => !row.agreedMemberIds.includes(id)).map(name),
      canAgree: adults.includes(ctx.memberId) && !row.agreedMemberIds.includes(ctx.memberId),
    };
  }
}
