// SPDX-License-Identifier: AGPL-3.0-or-later
import { AsyncLocalStorage } from 'node:async_hooks';
import { FieldCrypto } from '@fiscus/crypto';
import {
  type DbHandle,
  type Executor,
  householdMembers,
  setContext,
  settleUpSimplifyConsents,
  withContext,
} from '@fiscus/db';
import { guardActivity, type HouseholdActivity } from '@fiscus/ledger';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { DB } from '../database/database.module.js';
import type { HouseholdContext } from './household-context.js';

// The activity gate lives in @fiscus/ledger, so the worker records its writes the same way. This
// is the api's side of it: a Nest provider that opens the request's household transaction.
export {
  type Actor,
  type ActivityInput,
  HouseholdActivity,
  UnrecordedWriteError,
} from '@fiscus/ledger';

/** The transaction `atomic` opened, which runs for the same member inside it join. */
interface Open {
  tx: Executor;
  householdId: string;
  memberId: string;
  userId: string;
}
const opened = new AsyncLocalStorage<Open>();
const sameMember = (o: Open | undefined, ctx: HouseholdContext): o is Open =>
  !!o &&
  o.householdId === ctx.householdId &&
  o.memberId === ctx.memberId &&
  o.userId === ctx.userId;

/**
 * The only way household feature code reaches the database. Every query runs in a transaction
 * carrying the household context that row-level security enforces (#18/#19), and any transaction
 * that writes household data must record activity, or it rolls back (ADR 0013).
 * Enforced by architecture.test.ts.
 */
@Injectable()
export class HouseholdScope {
  constructor(
    @Inject(DB) private readonly db: DbHandle,
    private readonly crypto: FieldCrypto,
  ) {}

  run<T>(
    ctx: HouseholdContext,
    fn: (tx: Executor, activity: HouseholdActivity) => Promise<T>,
  ): Promise<T> {
    const open = opened.getStore();
    if (sameMember(open, ctx)) return this.#nested(open, ctx, fn);
    return withContext(
      this.db.db,
      { householdId: ctx.householdId, memberId: ctx.memberId, userId: ctx.userId, system: false },
      (tx) =>
        guardActivity(
          tx,
          ctx.householdId,
          { kind: 'user', userId: ctx.userId, memberId: ctx.memberId },
          this.crypto,
          fn,
        ),
    );
  }

  /**
   * Runs `fn` and every `run` it makes as the same member in **one** transaction, so they commit or
   * roll back together: a change and the record that makes it revertible (#205, the MCP's change
   * batches). Each `run` inside is a savepoint with its own activity gate, which answers for its own
   * writes only; one that throws rolls back to its savepoint, so a caller can catch it and go on.
   * Opt-in: a plain `run` still opens its own transaction. Runs inside must not be concurrent (one
   * connection), so await them one at a time.
   */
  atomic<T>(ctx: HouseholdContext, fn: () => Promise<T>): Promise<T> {
    if (sameMember(opened.getStore(), ctx)) return fn();
    return withContext(
      this.db.db,
      { householdId: ctx.householdId, memberId: ctx.memberId, userId: ctx.userId, system: false },
      (tx) =>
        opened.run(
          { tx, householdId: ctx.householdId, memberId: ctx.memberId, userId: ctx.userId },
          fn,
        ),
    );
  }

  /** A `run` inside `atomic`: a savepoint in its transaction, gated on its own writes (ADR 0013). */
  #nested<T>(
    open: Open,
    ctx: HouseholdContext,
    fn: (tx: Executor, activity: HouseholdActivity) => Promise<T>,
  ): Promise<T> {
    return open.tx.transaction(async (sp) => {
      // The write flag is the transaction's; earlier runs already answered for theirs, so this one
      // starts it clear, and puts it back after (a savepoint that rolls back restores it anyway).
      const { rows } = await sp.execute<{ wrote: string }>(
        sql`SELECT coalesce(current_setting('fiscus.household_write', true), '') AS wrote`,
      );
      const earlier = rows[0]?.wrote === 'on';
      if (earlier) await sp.execute(sql`SELECT set_config('fiscus.household_write', '', true)`);
      const result = await guardActivity(
        sp,
        ctx.householdId,
        { kind: 'user', userId: ctx.userId, memberId: ctx.memberId },
        this.crypto,
        fn,
      );
      if (earlier) await sp.execute(sql`SELECT set_config('fiscus.household_write', 'on', true)`);
      return result;
    });
  }

  /**
   * For becoming a member: creating a household, or joining one. `enter` runs in the household's
   * context with the user (if known yet) and no member, and makes the membership through a
   * definer function that checks that context (fiscus_create_household, fiscus_join_household;
   * #271). Then `fn` runs as the new member, under the usual policies. The api never has system
   * context: only the worker's database role does.
   */
  join<T>(
    householdId: string,
    userId: string | null,
    enter: (tx: Executor) => Promise<{ userId: string; memberId: string }>,
    fn: (tx: Executor, activity: HouseholdActivity, member: { memberId: string }) => Promise<T>,
  ): Promise<T> {
    return withContext(
      this.db.db,
      { householdId, memberId: null, userId, system: false },
      async (tx) => {
        const who = await enter(tx);
        await setContext(tx, who);
        return guardActivity(
          tx,
          householdId,
          { kind: 'user', userId: who.userId, memberId: who.memberId },
          this.crypto,
          (tx, activity) => fn(tx, activity, { memberId: who.memberId }),
        );
      },
    );
  }

  /**
   * Reads what another member sees, for the one thing they agreed to: settling with the fewest
   * transfers (#262, D31). A plan between three or more people needs everyone's balances with each
   * other, and no one person can see them all. So this runs `fn` in `memberId`'s own context, as
   * the worker does for their notifications, and only when both of you have agreed. It's read-only:
   * nothing can be written as them. What comes back stays on the server; the caller returns only
   * the payments you're part of.
   */
  readAsAgreed<T>(
    ctx: HouseholdContext,
    memberId: string,
    fn: (tx: Executor) => Promise<T>,
  ): Promise<T> {
    return withContext(
      this.db.db,
      { householdId: ctx.householdId, memberId: ctx.memberId, userId: ctx.userId, system: false },
      async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        const rows = await tx
          .select({ memberId: householdMembers.id, userId: householdMembers.userId })
          .from(householdMembers)
          .innerJoin(
            settleUpSimplifyConsents,
            and(
              eq(settleUpSimplifyConsents.householdId, householdMembers.householdId),
              eq(settleUpSimplifyConsents.memberId, householdMembers.id),
            ),
          )
          .where(
            and(
              inArray(householdMembers.id, [ctx.memberId, memberId]),
              isNull(householdMembers.leftAt),
              isNotNull(householdMembers.userId),
              ne(householdMembers.role, 'viewer'),
            ),
          );
        const them = rows.find((r) => r.memberId === memberId);
        if (memberId === ctx.memberId || rows.length !== 2 || !them?.userId) {
          throw new Error('Both members must have agreed to settle with the fewest transfers');
        }
        await setContext(tx, { userId: them.userId, memberId });
        return fn(tx);
      },
    );
  }
}
