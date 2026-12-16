// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto, HouseholdFieldContext } from '@fiscus/crypto';
import {
  type Database,
  enqueueNotification,
  type Executor,
  type MemberMoveBalance,
  type MaintenanceSession,
  memberMoves,
  newId,
  startMaintenance,
} from '@fiscus/db';
import { matchCategories, moveRule, type MoveOutPlan } from '@fiscus/domain';
import { describeError } from '@fiscus/env';
import { HouseholdActivity, planMemberMoveOut, replaceOwners } from '@fiscus/ledger';
import { MEMBER_MOVE_STEPS } from '@fiscus/shared';
import { Logger } from '@nestjs/common';
import { appLink } from '../notify/rules/member.js';
import { eq, sql, type SQL } from 'drizzle-orm';

// Moving out (#253, ADR 0012 step 3 and §Mechanism, budgeting walkthrough D37). The api has made
// the new household and a `member_moves` row in it; this does the rest, as fiscus_maintenance
// (BYPASSRLS, the only way across households), one step per transaction:
//
// 1. plan: what moves, worked out as the preview did (@fiscus/domain planMoveOut), and kept with
//    the move, ids and all, so a restart moves exactly the same;
// 2. copy: the categories, groups and tags their data uses, into the new household, matched to its
//    own where they're the same;
// 3. move: their accounts and everything under them, their bank connections made with the
//    server's keys, their budget, goals and rules, with their ids. Encrypted values are decrypted
//    with the old household's key and encrypted with the new one's. One transaction: what points
//    from one row to another (a goal's claims on an account, a pay-down goal's debt) is never half
//    moved. Foreign keys are checked at its commit (migration 0122);
// 4. what they could see of everything else is copied, read-only (#257, D38): each joint or shared
//    account, closed, in the copy the api made with the move, with new ids. Taken before step 5,
//    while they still could see it;
// 5. joint accounts stay, without them: their share passes to the other owners;
// 6. they leave the household (`left_at`), and both households' activity records it. The owners
//    are told.
//
// Each step records that it's done in the same transaction, so a crash carries on after the last
// one, and every write checks where its rows are, so no step does anything twice.

/** What the move works from, kept in `member_moves.plan`. */
export interface StoredPlan {
  fromHouseholdId: string;
  fromMemberId: string;
  householdId: string;
  memberId: string;
  userId: string;
  /** The owner who removed them (#266), as a member of the household left; null when they left. */
  removedByMemberId?: string | null;
  /** Today where they're leaving: joint accounts' owners change from today. */
  today: string;
  accounts: string[];
  connections: string[];
  relinkConnections: string[];
  joint: MoveOutPlan['jointAccounts'];
  budgetId: string | null;
  goals: string[];
  claimsEnding: MoveOutPlan['claimsEnding'];
  rules: string[];
  /** Old category id to the new household's, and the ones to copy (with their new group). */
  categories: Record<string, string>;
  copyCategories: { from: string; id: string; groupId: string }[];
  copyGroups: { from: string; id: string }[];
  tags: Record<string, string>;
  /**
   * What they could see of the accounts that aren't theirs, copied into the read-only copy (#257,
   * D38): each account, and whether its transactions come or only its balances. Absent for a move
   * planned before copies existed.
   */
  history?: {
    copyId: string;
    groupId: string;
    accounts: { id: string; transactions: boolean }[];
  };
}

export interface MemberMoveOptions {
  pollMs: number;
  leaseMs: number;
  now?: () => Date;
}

export const DEFAULT_MEMBER_MOVE_OPTIONS: MemberMoveOptions = { pollMs: 15_000, leaseMs: 600_000 };

/** A move that can't go ahead: recorded on it as its code. */
class MoveRefused extends Error {
  constructor(readonly code: string) {
    super(`Move refused: ${code}`);
  }
}

const uuids = (list: readonly string[]) =>
  list.length === 0
    ? sql`ARRAY[]::uuid[]`
    : sql`ARRAY[${sql.join(
        list.map((v) => sql`${v}`),
        sql`, `,
      )}]::uuid[]`;

const exec = (tx: Executor, query: SQL) => tx.execute(query);
const rows = async <T extends Record<string, unknown>>(tx: Executor, query: SQL) =>
  (await tx.execute<T>(query)).rows;

const todayIn = (timeZone: string, now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(now);

const noteContext = (
  householdId: string,
  transactionId: string,
  author: string | null,
): HouseholdFieldContext => ({
  householdId,
  table: 'transaction_notes',
  column: 'body_enc',
  rowId: `${transactionId}:${author ?? 'shared'}`,
});
const accountContext = (
  householdId: string,
  accountId: string,
  column: 'notes_enc' | 'account_number_enc' | 'address_enc',
): HouseholdFieldContext => ({ householdId, table: 'accounts', column, rowId: accountId });
const secretContext = (householdId: string, connectionId: string): HouseholdFieldContext => ({
  householdId,
  table: 'connection_secrets',
  column: 'secret_enc',
  rowId: connectionId,
});

export class MemberMoves {
  readonly #db: Database;
  readonly #crypto: FieldCrypto;
  readonly #options: MemberMoveOptions;
  readonly #logger: Pick<Logger, 'log' | 'warn' | 'error'>;
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<void> | null = null;
  #stopped = true;

  constructor(
    db: Database,
    crypto: FieldCrypto,
    options: Partial<MemberMoveOptions> = {},
    logger?: Pick<Logger, 'log' | 'warn' | 'error'>,
  ) {
    this.#db = db;
    this.#crypto = crypto;
    this.#options = { ...DEFAULT_MEMBER_MOVE_OPTIONS, ...options };
    this.#logger = logger ?? new Logger('MemberMoves');
  }

  start(): void {
    this.#stopped = false;
    const tick = () => {
      if (this.#stopped) return;
      this.#running = this.pass()
        .then(() => undefined)
        .catch((error: unknown) => this.#logger.error(`Moves failed: ${describeError(error)}`))
        .finally(() => {
          this.#running = null;
          if (!this.#stopped) this.#timer = setTimeout(tick, this.#options.pollMs);
        });
    };
    this.#timer = setTimeout(tick, 0);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    await this.#running;
  }

  /** Carries on with every move that's due. Returns how many it finished. */
  async pass(): Promise<number> {
    const { rows: due } = await this.#db.execute<{ move_id: string; household_id: string }>(
      sql`SELECT move_id, household_id FROM fiscus_claim_member_moves(5,
            ${`${Math.round(this.#options.leaseMs / 1000)} seconds`}::interval)`,
    );
    let done = 0;
    for (const { move_id: id } of due) {
      try {
        if (await this.run(id)) done++;
      } catch (error) {
        this.#logger.error(`Move ${id} stopped: ${describeError(error)}`);
      }
    }
    return done;
  }

  /** Runs one move's remaining steps. True once it's done. */
  async run(moveId: string, options: { stopAfter?: number } = {}): Promise<boolean> {
    const session = await startMaintenance(this.#db, {
      job: 'member-move',
      reason: 'a member moving out to a household of their own',
    });
    const move = await session.transaction(async (tx) => {
      const [m] = await tx.select().from(memberMoves).where(eq(memberMoves.id, moveId));
      return m;
    });
    if (!move || move.status === 'done' || move.status === 'failed') return false;
    let step = move.step;
    try {
      while (step < MEMBER_MOVE_STEPS) {
        if (options.stopAfter !== undefined && step >= options.stopAfter) return false;
        const next = step + 1;
        await session.transaction(async (tx) => {
          await exec(tx, sql`SET CONSTRAINTS ALL DEFERRED`);
          // The row decides: another worker that took over a lapsed lease may be further on.
          const [current] = await tx
            .select()
            .from(memberMoves)
            .where(eq(memberMoves.id, moveId))
            .for('update');
          if (!current || current.step !== step) throw new Error('The move changed under it');
          if (next === 1) {
            await this.#plan(tx, current);
          } else {
            const plan = current.plan as unknown as StoredPlan;
            if (next === 2) await this.#copy(tx, plan);
            if (next === 3) await this.#move(tx, plan);
            if (next === 4) await this.#history(tx, plan);
            if (next === 5) await this.#joint(tx, plan);
            if (next === 6) await this.#leave(tx, plan, current.id, current.finalBalances);
          }
          await tx
            .update(memberMoves)
            .set({
              step: next,
              status: next === MEMBER_MOVE_STEPS ? 'done' : 'moving',
              finishedAt: next === MEMBER_MOVE_STEPS ? new Date() : null,
              leaseUntil: next === MEMBER_MOVE_STEPS ? null : current.leaseUntil,
              updatedAt: new Date(),
            })
            .where(eq(memberMoves.id, moveId));
        });
        step = next;
      }
      this.#logger.log(`Move ${moveId} done`);
      return true;
    } catch (error) {
      await this.#failed(session, moveId, step, error);
      throw error;
    }
  }

  /** Before anything moved, a refusal ends it; otherwise it's tried again later. */
  async #failed(session: MaintenanceSession, moveId: string, step: number, error: unknown) {
    const refused = error instanceof MoveRefused && step === 0 ? error.code : null;
    await session.transaction(async (tx) => {
      const [m] = await tx.select().from(memberMoves).where(eq(memberMoves.id, moveId));
      if (!m) return;
      const attempts = m.attempts + 1;
      await tx
        .update(memberMoves)
        .set(
          refused
            ? {
                status: 'failed',
                errorCode: refused,
                finishedAt: new Date(),
                leaseUntil: null,
                attempts,
              }
            : {
                attempts,
                // Backs off: a minute, then longer, up to an hour.
                leaseUntil: new Date(
                  Date.now() + Math.min(60, 2 ** Math.min(attempts - 1, 6)) * 60_000,
                ),
              },
        )
        .where(eq(memberMoves.id, moveId));
      if (refused) {
        await new HouseholdActivity(tx, m.householdId, this.#actor(m), this.#crypto).record({
          action: 'member_move.failed',
          targetType: 'member_move',
          targetId: m.id,
          metadata: { code: refused },
        });
      }
    });
  }

  #actor(m: { memberId: string }, userId: string | null = null) {
    return { kind: 'user' as const, userId, memberId: m.memberId };
  }

  /** Step 1: what moves, kept with the move. */
  async #plan(tx: Executor, move: typeof memberMoves.$inferSelect): Promise<void> {
    const [from] = await rows<{
      user_id: string | null;
      left_at: Date | null;
      status: string;
      timezone: string;
    }>(
      tx,
      sql`SELECT m.user_id, m.left_at, h.status, h.timezone FROM household_members m
          JOIN households h ON h.id = m.household_id
          WHERE m.id = ${move.fromMemberId} AND m.household_id = ${move.fromHouseholdId}
          FOR UPDATE OF m`,
    );
    const [to] = await rows<{ user_id: string | null }>(
      tx,
      sql`SELECT user_id FROM household_members
          WHERE id = ${move.memberId} AND household_id = ${move.householdId} AND left_at IS NULL`,
    );
    if (!from || from.left_at || from.status !== 'active') throw new MoveRefused('left');
    if (!to || !from.user_id || to.user_id !== from.user_id) throw new MoveRefused('not_theirs');
    const { plan } = await planMemberMoveOut(tx, move.fromHouseholdId, move.fromMemberId);
    if (plan.blockers.length > 0) throw new MoveRefused(plan.blockers[0]!);

    // What they can see of the accounts that aren't theirs, as row-level security would show them
    // (fiscus_account_access, permissions §4): owners and full or view-only sharing show the
    // transactions; balance-only, the balances. Private ones, and others' copies, not at all.
    const H = move.fromHouseholdId;
    const [copy] = await rows<{ id: string }>(
      tx,
      sql`SELECT id FROM history_copies WHERE move_id = ${move.id} AND household_id = ${move.householdId}`,
    );
    const seen = copy
      ? await rows<{ id: string; level: string }>(
          tx,
          sql`SELECT a.id, CASE WHEN o.member_id IS NOT NULL THEN 'owner' ELSE a.visibility::text END AS level
              FROM accounts a
              LEFT JOIN account_owners o ON o.account_id = a.id AND o.member_id = ${move.fromMemberId}
              WHERE a.household_id = ${H} AND a.history_copy_id IS NULL
                AND NOT (a.id = ANY (${uuids(plan.accounts.map((a) => a.id))}))
                AND (o.member_id IS NOT NULL OR a.visibility <> 'private')
              ORDER BY a.sort_order, a.name, a.id`,
        )
      : [];
    const withTransactions = seen.filter((a) => a.level !== 'balance_only').map((a) => a.id);
    // The categories and tags those transactions use come too, as the move's own do.
    const extraCategories = await rows<{
      id: string;
      name: string;
      group_id: string;
      group_name: string;
      group_kind: string;
      system_key: string | null;
    }>(
      tx,
      sql`SELECT c.id, c.name, c.group_id, g.name AS group_name, g.kind::text AS group_kind,
                 c.system_key
          FROM categories c JOIN category_groups g ON g.id = c.group_id
          WHERE c.household_id = ${H} AND NOT (c.id = ANY (${uuids(plan.categories.map((c) => c.id))}))
            AND c.id IN (
              SELECT category_id FROM transactions WHERE household_id = ${H}
                AND account_id = ANY (${uuids(withTransactions)}) AND deleted_at IS NULL
              UNION SELECT transfer_previous_category_id FROM transactions WHERE household_id = ${H}
                AND account_id = ANY (${uuids(withTransactions)}) AND deleted_at IS NULL)
          ORDER BY g.sort_order, c.sort_order, c.id`,
    );
    const extraTags = await rows<{ id: string }>(
      tx,
      sql`SELECT DISTINCT tt.tag_id AS id FROM transaction_tags tt JOIN transactions x ON x.id = tt.transaction_id
          WHERE x.household_id = ${H} AND x.account_id = ANY (${uuids(withTransactions)})
            AND x.deleted_at IS NULL AND NOT (tt.tag_id = ANY (${uuids(plan.tags.map((t) => t.id))}))`,
    );
    const allCategories = [
      ...plan.categories,
      ...extraCategories.map((c) => ({
        id: c.id,
        name: c.name,
        groupId: c.group_id,
        groupName: c.group_name,
        groupKind: c.group_kind,
        systemKey: c.system_key,
      })),
    ];

    // The new household's own categories (its defaults) take the place of matching ones.
    const existing = await rows<{
      id: string;
      name: string;
      group_id: string;
      group_name: string;
      system_key: string | null;
    }>(
      tx,
      sql`SELECT c.id, c.name, c.group_id, g.name AS group_name, c.system_key
          FROM categories c JOIN category_groups g ON g.id = c.group_id
          WHERE c.household_id = ${move.householdId}`,
    );
    const matched = matchCategories(
      allCategories,
      existing.map((c) => ({
        id: c.id,
        name: c.name,
        groupId: c.group_id,
        groupName: c.group_name,
        systemKey: c.system_key,
      })),
    );
    const categories: Record<string, string> = {};
    const copyCategories: StoredPlan['copyCategories'] = [];
    const copyGroups = new Map<string, string>();
    for (const c of allCategories) {
      const m = matched.get(c.id)!;
      if (m.categoryId) {
        categories[c.id] = m.categoryId;
        continue;
      }
      let groupId = m.groupId;
      if (!groupId) {
        groupId = copyGroups.get(c.groupId) ?? newId();
        copyGroups.set(c.groupId, groupId);
      }
      const id = newId();
      categories[c.id] = id;
      copyCategories.push({ from: c.id, id, groupId });
    }
    const stored: StoredPlan = {
      fromHouseholdId: move.fromHouseholdId,
      fromMemberId: move.fromMemberId,
      householdId: move.householdId,
      memberId: move.memberId,
      userId: from.user_id,
      removedByMemberId: move.removedByMemberId ?? null,
      today: todayIn(from.timezone, new Date()),
      accounts: plan.accounts.map((a) => a.id),
      connections: plan.connections.filter((c) => c.outcome === 'moves').map((c) => c.id),
      relinkConnections: plan.connections.filter((c) => c.outcome === 'relink').map((c) => c.id),
      joint: plan.jointAccounts,
      budgetId: plan.budgetId,
      goals: plan.goals.map((g) => g.id),
      claimsEnding: plan.claimsEnding,
      rules: plan.rules.map((r) => r.id),
      categories,
      copyCategories,
      copyGroups: [...copyGroups].map(([groupFrom, id]) => ({ from: groupFrom, id })),
      tags: Object.fromEntries(
        [...plan.tags.map((t) => t.id), ...extraTags.map((t) => t.id)].map((t) => [t, newId()]),
      ),
      ...(copy
        ? {
            history: {
              copyId: copy.id,
              groupId: newId(),
              accounts: seen.map((a) => ({ id: a.id, transactions: a.level !== 'balance_only' })),
            },
          }
        : {}),
    };
    await tx
      .update(memberMoves)
      .set({ plan: stored as unknown as Record<string, unknown> })
      .where(eq(memberMoves.id, move.id));
    await this.#record(tx, stored, 'new', {
      action: 'member_move.planned',
      targetType: 'member_move',
      targetId: move.id,
      metadata: {
        accounts: stored.accounts.length,
        connections: stored.connections.length,
        goals: stored.goals.length,
        rules: stored.rules.length,
      },
    });
  }

  /** Step 2: categories, their groups, and tags, into the new household. */
  async #copy(tx: Executor, p: StoredPlan): Promise<void> {
    for (const g of p.copyGroups) {
      await exec(
        tx,
        sql`INSERT INTO category_groups (id, household_id, name, kind, sort_order)
            SELECT ${g.id}, ${p.householdId}, name, kind, sort_order + 1000 FROM category_groups
            WHERE id = ${g.from} AND household_id = ${p.fromHouseholdId}
            ON CONFLICT (id) DO NOTHING`,
      );
    }
    for (const c of p.copyCategories) {
      await exec(
        tx,
        sql`INSERT INTO categories (id, household_id, group_id, name, icon, one_sided, archived_at,
                                    sort_order)
            SELECT ${c.id}, ${p.householdId}, ${c.groupId}, name, icon, one_sided, archived_at,
                   sort_order
            FROM categories WHERE id = ${c.from} AND household_id = ${p.fromHouseholdId}
            ON CONFLICT (id) DO NOTHING`,
      );
    }
    for (const [from, id] of Object.entries(p.tags)) {
      await exec(
        tx,
        sql`INSERT INTO tags (id, household_id, name, color)
            SELECT ${id}, ${p.householdId}, name, color FROM tags
            WHERE id = ${from} AND household_id = ${p.fromHouseholdId}
            ON CONFLICT (id) DO NOTHING`,
      );
    }
    await this.#record(tx, p, 'new', {
      action: 'member_move.copied',
      targetType: 'household',
      targetId: p.householdId,
      metadata: {
        categories: Object.keys(p.categories).length,
        copiedCategories: p.copyCategories.length,
        tags: Object.keys(p.tags).length,
      },
    });
  }

  /** Step 3: everything that's theirs, in one transaction. */
  async #move(tx: Executor, p: StoredPlan): Promise<void> {
    const H = p.fromHouseholdId;
    const N = p.householdId;
    const A = uuids(p.accounts);
    const catMap = JSON.stringify(p.categories);
    const tagMap = JSON.stringify(p.tags);
    const cat = (column: SQL) =>
      sql`CASE WHEN ${column} IS NULL THEN NULL ELSE (${catMap}::jsonb ->> ${column}::text)::uuid END`;

    // Bank connections: none mid-sync, so the worker's sync never writes under it.
    const busy = await rows<{ id: string }>(
      tx,
      sql`SELECT id FROM connections WHERE id = ANY (${uuids([...p.connections, ...p.relinkConnections])})
          AND household_id = ${H} AND lease_until > now() FOR UPDATE`,
    );
    if (busy.length > 0) throw new Error('A bank connection is syncing; trying again later');

    // Household-key connections can't change Plaid accounts (ADR 0008): ended here, as
    // disconnecting does (the worker then removes the Item and its secret); re-linked there.
    await exec(
      tx,
      sql`UPDATE connections SET status = 'disconnected', disconnect_requested = true,
            next_sync_at = now(), updated_at = now()
          WHERE id = ANY (${uuids(p.relinkConnections)}) AND household_id = ${H}`,
    );
    // Accounts that stay let go of a connection that moves (their bank login goes with them);
    // accounts that move let go of one that doesn't.
    await exec(
      tx,
      sql`UPDATE accounts SET connection_id = NULL, updated_at = now()
          WHERE household_id = ${H} AND (
            (connection_id = ANY (${uuids(p.connections)}) AND NOT (id = ANY (${A})))
            OR (connection_id = ANY (${uuids(p.relinkConnections)}))
            OR (id = ANY (${A}) AND connection_id IS NOT NULL
                AND NOT (connection_id = ANY (${uuids(p.connections)}))))`,
    );
    await exec(
      tx,
      sql`DELETE FROM sync_holds WHERE household_id = ${H} AND (
            (connection_id = ANY (${uuids(p.connections)}) AND NOT (account_id = ANY (${A})))
            OR (account_id = ANY (${A}) AND NOT (connection_id = ANY (${uuids(p.connections)}))))`,
    );
    for (const c of await rows<{ connection_id: string; secret_enc: Buffer }>(
      tx,
      sql`SELECT connection_id, secret_enc FROM connection_secrets
          WHERE connection_id = ANY (${uuids(p.connections)}) AND household_id = ${H}`,
    )) {
      const secret = await this.#crypto.decrypt(secretContext(H, c.connection_id), c.secret_enc);
      const secretEnc = await this.#crypto.encrypt(secretContext(N, c.connection_id), secret);
      await exec(
        tx,
        sql`UPDATE connection_secrets SET household_id = ${N}, secret_enc = ${secretEnc},
              updated_at = now()
            WHERE connection_id = ${c.connection_id}`,
      );
    }
    await exec(
      tx,
      sql`UPDATE connections SET household_id = ${N}, owner_member_id = ${p.memberId},
            replaces_connection_id = CASE WHEN replaces_connection_id = ANY (${uuids(p.connections)})
                                          THEN replaces_connection_id END,
            updated_at = now()
          WHERE id = ANY (${uuids(p.connections)}) AND household_id = ${H}`,
    );

    // What links the moving transactions to ones that stay: unlinked, on both sides.
    const moving = sql`SELECT id FROM transactions WHERE household_id = ${H} AND account_id = ANY (${A})`;
    await exec(
      tx,
      sql`WITH crossing AS (
            SELECT DISTINCT t.transfer_group_id AS g FROM transactions t
            WHERE t.household_id = ${H} AND t.account_id = ANY (${A}) AND t.transfer_group_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM transactions o WHERE o.transfer_group_id = t.transfer_group_id
                          AND NOT (o.account_id = ANY (${A})))
          )
          UPDATE transactions SET transfer_group_id = NULL, transfer_external = true, updated_at = now()
          WHERE transfer_group_id IN (SELECT g FROM crossing)`,
    );
    await exec(
      tx,
      sql`UPDATE transactions SET transfer_expected_account_id = NULL, transfer_expected_days = NULL
          WHERE household_id = ${H} AND transfer_expected_account_id IS NOT NULL AND (
            (account_id = ANY (${A}) AND NOT (transfer_expected_account_id = ANY (${A})))
            OR (NOT (account_id = ANY (${A})) AND transfer_expected_account_id = ANY (${A})))`,
    );
    // Imports: a transaction moved between accounts keeps the import it came from (TXN-12).
    await exec(
      tx,
      sql`UPDATE transactions SET import_batch_id = NULL
          WHERE household_id = ${H} AND import_batch_id IS NOT NULL
            AND (account_id = ANY (${A})) <> (import_batch_id IN (
              SELECT id FROM import_batches WHERE household_id = ${H} AND account_id = ANY (${A})))`,
    );
    await exec(
      tx,
      sql`UPDATE balance_snapshots SET import_batch_id = NULL
          WHERE household_id = ${H} AND import_batch_id IS NOT NULL
            AND (account_id = ANY (${A})) <> (import_batch_id IN (
              SELECT id FROM import_batches WHERE household_id = ${H} AND account_id = ANY (${A})))`,
    );
    // A settle-up paid with a transfer that moves stays, as paid another way: it's between members
    // of the household they leave.
    await exec(
      tx,
      sql`UPDATE settlements SET kind = 'paid', transaction_id = NULL
          WHERE household_id = ${H} AND transaction_id IN (${moving})`,
    );
    // Who a purchase is for: the new household has only them, and no attribution is the account's
    // owner. Flags on it are between members of the household they leave.
    await exec(
      tx,
      sql`DELETE FROM transaction_attributions WHERE household_id = ${H} AND transaction_id IN (${moving})`,
    );
    await exec(
      tx,
      sql`DELETE FROM attribution_flags WHERE household_id = ${H} AND transaction_id IN (${moving})`,
    );
    // Notes: the shared one and theirs move, re-encrypted. Someone else's private note goes.
    await exec(
      tx,
      sql`DELETE FROM transaction_notes WHERE household_id = ${H} AND transaction_id IN (${moving})
            AND author_member_id IS NOT NULL AND author_member_id <> ${p.fromMemberId}`,
    );
    for (const n of await rows<{
      id: string;
      transaction_id: string;
      author_member_id: string | null;
      body_enc: Buffer;
    }>(
      tx,
      sql`SELECT id, transaction_id, author_member_id, body_enc FROM transaction_notes
          WHERE household_id = ${H} AND transaction_id IN (${moving})`,
    )) {
      const author = n.author_member_id ? p.memberId : null;
      const body = await this.#crypto.decrypt(
        noteContext(H, n.transaction_id, n.author_member_id),
        n.body_enc,
      );
      const bodyEnc = await this.#crypto.encrypt(noteContext(N, n.transaction_id, author), body);
      await exec(
        tx,
        sql`UPDATE transaction_notes SET household_id = ${N}, author_member_id = ${author},
              updated_by_member_id = ${p.memberId}, body_enc = ${bodyEnc}
            WHERE id = ${n.id}`,
      );
    }
    await exec(
      tx,
      sql`UPDATE transaction_tags SET household_id = ${N},
            tag_id = (${tagMap}::jsonb ->> tag_id::text)::uuid
          WHERE household_id = ${H} AND transaction_id IN (${moving})`,
    );

    // Goals: claims that end are recorded on the goal, then go.
    for (const c of p.claimsEnding) {
      await exec(
        tx,
        sql`INSERT INTO goal_claim_events (id, household_id, goal_id, account_id, reason,
              amount_before_minor, percent_before_bps)
            SELECT ${newId()}, household_id, goal_id, account_id, 'ended', amount_minor, percent_bps
            FROM goal_claims WHERE goal_id = ${c.goalId} AND account_id = ${c.accountId}
              AND household_id = ${H}`,
      );
      await exec(
        tx,
        sql`DELETE FROM goal_claims WHERE goal_id = ${c.goalId} AND account_id = ${c.accountId}
            AND household_id = ${H}`,
      );
    }

    // Purchases paid from a goal (#139): the link goes with them when the purchase and its goal
    // both move. A purchase leaving its goal behind, or a goal leaving the purchase, drops the
    // link; what it took stays spent, as it was (goals walkthrough G27).
    const movingGoals = uuids(p.goals);
    await exec(
      tx,
      sql`UPDATE goal_spend_draws SET household_id = ${N}
          WHERE household_id = ${H} AND transaction_id IN (
            SELECT transaction_id FROM goal_spends WHERE household_id = ${H}
              AND goal_id = ANY (${movingGoals}) AND transaction_id IN (${moving}))`,
    );
    await exec(
      tx,
      sql`UPDATE goal_spends SET household_id = ${N}
          WHERE household_id = ${H} AND goal_id = ANY (${movingGoals})
            AND transaction_id IN (${moving})`,
    );
    await exec(
      tx,
      sql`DELETE FROM goal_spends WHERE household_id = ${H}
            AND (goal_id = ANY (${movingGoals}) OR transaction_id IN (${moving}))`,
    );

    // Copies they took from households they left before (#257) go on with them, whole.
    await exec(
      tx,
      sql`UPDATE history_copies SET household_id = ${N}, member_id = ${p.memberId}
          WHERE household_id = ${H} AND member_id = ${p.fromMemberId}`,
    );

    // The accounts, and what's under them.
    await exec(
      tx,
      sql`DELETE FROM account_owner_periods WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    await exec(
      tx,
      sql`DELETE FROM account_owners WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    await exec(
      tx,
      sql`INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
          SELECT id, ${p.memberId}, ${N}, 10000 FROM unnest(${A}) AS id
          ON CONFLICT DO NOTHING`,
    );
    await exec(
      tx,
      sql`DELETE FROM account_placements WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    await exec(
      tx,
      sql`DELETE FROM funding_targets WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    for (const table of ['balance_snapshots', 'account_liabilities', 'sync_holds']) {
      await exec(
        tx,
        sql`UPDATE ${sql.identifier(table)} SET household_id = ${N}
            WHERE household_id = ${H} AND account_id = ANY (${A})`,
      );
    }
    // Investments (#142): the securities what moves uses are copied, with new ids (both households
    // keep theirs), and the holdings, trades and lots on the accounts move with them.
    await exec(
      tx,
      sql`CREATE TEMP TABLE moved_securities (old uuid PRIMARY KEY, new uuid NOT NULL) ON COMMIT DROP`,
    );
    await exec(
      tx,
      sql`INSERT INTO moved_securities (old, new)
          SELECT DISTINCT security_id, gen_random_uuid() FROM (
            SELECT security_id FROM holdings WHERE household_id = ${H} AND account_id = ANY (${A})
            UNION SELECT security_id FROM investment_transactions
              WHERE household_id = ${H} AND account_id = ANY (${A}) AND security_id IS NOT NULL
            UNION SELECT security_id FROM lots WHERE household_id = ${H} AND account_id = ANY (${A})
          ) used`,
    );
    await exec(
      tx,
      sql`INSERT INTO securities (id, household_id, ticker, name, type, currency, provider_security_id)
          SELECT m.new, ${N}, s.ticker, s.name, s.type, s.currency, s.provider_security_id
          FROM securities s JOIN moved_securities m ON m.old = s.id`,
    );
    for (const table of ['holdings', 'investment_transactions', 'lots']) {
      await exec(
        tx,
        sql`UPDATE ${sql.identifier(table)} t SET household_id = ${N},
              security_id = coalesce((SELECT m.new FROM moved_securities m WHERE m.old = t.security_id), t.security_id)
            WHERE t.household_id = ${H} AND t.account_id = ANY (${A})`,
      );
    }
    await exec(
      tx,
      sql`UPDATE investment_transactions SET created_by_member_id = ${p.memberId}
          WHERE household_id = ${N} AND account_id = ANY (${A}) AND created_by_member_id IS NOT NULL`,
    );
    await exec(
      tx,
      sql`UPDATE recurring_series SET household_id = ${N}, created_by_member_id = ${p.memberId},
            responsible_member_id = NULL
          WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    await exec(
      tx,
      sql`UPDATE recurring_marks SET household_id = ${N}, created_by_member_id = ${p.memberId}
          WHERE household_id = ${H} AND series_id IN (
            SELECT id FROM recurring_series WHERE household_id = ${N} AND account_id = ANY (${A}))`,
    );
    await exec(
      tx,
      sql`UPDATE recurring_dismissals SET household_id = ${N}, created_by_member_id = ${p.memberId}
          WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    await exec(
      tx,
      sql`UPDATE import_batches SET household_id = ${N}, member_id = ${p.memberId}, profile_id = NULL,
            reverted_by_member_id = CASE WHEN reverted_by_member_id IS NULL THEN NULL ELSE ${p.memberId}::uuid END
          WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    await exec(
      tx,
      sql`UPDATE transactions SET household_id = ${N}, category_id = ${cat(sql`category_id`)},
            transfer_previous_category_id = ${cat(sql`transfer_previous_category_id`)}
          WHERE household_id = ${H} AND account_id = ANY (${A})`,
    );
    for (const a of await rows<{
      id: string;
      notes_enc: Buffer | null;
      account_number_enc: Buffer | null;
      address_enc: Buffer | null;
    }>(
      tx,
      sql`SELECT id, notes_enc, account_number_enc, address_enc FROM accounts
          WHERE household_id = ${H} AND id = ANY (${A})`,
    )) {
      const again = async (
        column: 'notes_enc' | 'account_number_enc' | 'address_enc',
        value: Buffer | null,
      ) =>
        value
          ? this.#crypto.encrypt(
              accountContext(N, a.id, column),
              await this.#crypto.decrypt(accountContext(H, a.id, column), value),
            )
          : null;
      await exec(
        tx,
        sql`UPDATE accounts SET household_id = ${N}, reviewer_member_id = NULL,
              notes_enc = ${await again('notes_enc', a.notes_enc)},
              account_number_enc = ${await again('account_number_enc', a.account_number_enc)},
              address_enc = ${await again('address_enc', a.address_enc)},
              updated_at = now()
            WHERE id = ${a.id}`,
      );
      // Not tied to the account: it's in the other household now, so nobody here could see the
      // event, the worker's own checks of the chain included. Nor is it in the feed.
      await this.#record(tx, p, 'old', {
        action: 'account.moved_out',
        targetType: 'account',
        targetId: a.id,
        visibleToHousehold: false,
      });
      await this.#record(tx, p, 'new', {
        action: 'account.moved_in',
        targetType: 'account',
        targetId: a.id,
        accountId: a.id,
      });
    }

    // Their equity grants (#149): theirs alone, so they go with them, shared or not.
    await exec(
      tx,
      sql`UPDATE equity_grants SET household_id = ${N}, member_id = ${p.memberId}
          WHERE household_id = ${H} AND member_id = ${p.fromMemberId}`,
    );

    // Their budget (Mine).
    if (p.budgetId) {
      const B = p.budgetId;
      await exec(
        tx,
        sql`UPDATE budgets SET household_id = ${N}, member_id = ${p.memberId}
            WHERE id = ${B} AND household_id = ${H}`,
      );
      await exec(
        tx,
        sql`UPDATE budget_strategies SET household_id = ${N} WHERE budget_id = ${B} AND household_id = ${H}`,
      );
      await exec(
        tx,
        sql`UPDATE budget_amounts SET household_id = ${N}, category_id = ${cat(sql`category_id`)}
            WHERE budget_id = ${B} AND household_id = ${H}`,
      );
      await exec(
        tx,
        sql`UPDATE budget_categories SET household_id = ${N}, category_id = ${cat(sql`category_id`)}
            WHERE budget_id = ${B} AND household_id = ${H}`,
      );
      // Moves to or from a goal that stays go: the line isn't in this budget any more.
      await exec(
        tx,
        sql`DELETE FROM budget_moves WHERE budget_id = ${B} AND household_id = ${H} AND (
              (from_goal_id IS NOT NULL AND NOT (from_goal_id = ANY (${uuids(p.goals)})))
              OR (to_goal_id IS NOT NULL AND NOT (to_goal_id = ANY (${uuids(p.goals)}))))`,
      );
      await exec(
        tx,
        sql`UPDATE budget_moves SET household_id = ${N},
              from_category_id = ${cat(sql`from_category_id`)}, to_category_id = ${cat(sql`to_category_id`)}
            WHERE budget_id = ${B} AND household_id = ${H}`,
      );
      // A template's amounts are by category id.
      await exec(
        tx,
        sql`UPDATE budget_templates SET household_id = ${N}, amounts = coalesce((
              SELECT jsonb_object_agg(${catMap}::jsonb ->> k, v) FROM jsonb_each(amounts) AS e(k, v)
              WHERE ${catMap}::jsonb ? k), '{}'::jsonb)
            WHERE budget_id = ${B} AND household_id = ${H}`,
      );
      await this.#record(tx, p, 'new', {
        action: 'budget.moved_in',
        targetType: 'budget',
        targetId: B,
      });
    }

    // Their goals, and the household's pay-down goals on a debt that moved: theirs now.
    const G = uuids(p.goals);
    await exec(
      tx,
      sql`UPDATE goals SET household_id = ${N}, member_id = ${p.memberId}
          WHERE id = ANY (${G}) AND household_id = ${H}`,
    );
    for (const table of ['goal_claims', 'goal_plans']) {
      await exec(
        tx,
        sql`UPDATE ${sql.identifier(table)} SET household_id = ${N}
            WHERE goal_id = ANY (${G}) AND household_id = ${H}`,
      );
    }
    await exec(
      tx,
      sql`UPDATE goal_claim_events SET household_id = ${N},
            member_id = CASE WHEN member_id IS NULL THEN NULL ELSE ${p.memberId}::uuid END
          WHERE goal_id = ANY (${G}) AND household_id = ${H}`,
    );

    // Their rules, as they apply in the new household.
    const ruleRows = await rows<{
      id: string;
      conditions: Record<string, unknown>;
      actions: Record<string, unknown>;
    }>(
      tx,
      sql`SELECT id, conditions, actions FROM rules
          WHERE id = ANY (${uuids(p.rules)}) AND household_id = ${H}`,
    );
    const maps = {
      accounts: new Set(p.accounts),
      categories: new Map(Object.entries(p.categories)),
      tags: new Map(Object.entries(p.tags)),
      goals: new Set(p.goals),
    };
    for (const r of ruleRows) {
      const moved = moveRule(r, maps);
      if (!moved) continue;
      await exec(
        tx,
        sql`UPDATE rules SET household_id = ${N}, member_id = ${p.memberId},
              author_member_id = ${p.memberId},
              conditions = ${JSON.stringify(moved.conditions)}::jsonb,
              actions = ${JSON.stringify(moved.actions)}::jsonb
            WHERE id = ${r.id}`,
      );
    }
    await this.#record(tx, p, 'new', {
      action: 'member_move.moved',
      targetType: 'household',
      targetId: N,
      metadata: {
        accounts: p.accounts.length,
        connections: p.connections.length,
        goals: p.goals.length,
        rules: ruleRows.length,
      },
    });
  }

  /**
   * Step 4: a read-only copy of the accounts they could see (#257, D38), into the copy the api made
   * with the move: closed, private to them, outside net worth, its transactions excluded and marked
   * reviewed, with new ids. Shared notes and their own come, re-encrypted; others' private notes,
   * who each purchase was for, transfers' links and anything after today don't.
   */
  async #history(tx: Executor, p: StoredPlan): Promise<void> {
    const h = p.history;
    if (!h) return;
    const H = p.fromHouseholdId;
    const N = p.householdId;
    const [copy] = await rows<{ name: string }>(
      tx,
      sql`SELECT from_household_name AS name FROM history_copies
          WHERE id = ${h.copyId} AND household_id = ${N}`,
    );
    // Deleted already, or nothing to copy: there's nothing to fill.
    if (!copy || h.accounts.length === 0) return;
    const all = uuids(h.accounts.map((a) => a.id));
    const withTransactions = uuids(h.accounts.filter((a) => a.transactions).map((a) => a.id));
    const catMap = JSON.stringify(p.categories);
    const tagMap = JSON.stringify(p.tags);
    const cat = (column: SQL) =>
      sql`CASE WHEN ${column} IS NULL THEN NULL ELSE (${catMap}::jsonb ->> ${column}::text)::uuid END`;

    // New ids for the accounts and transactions, old to new.
    await exec(
      tx,
      sql`CREATE TEMP TABLE history_ids (old uuid PRIMARY KEY, new uuid NOT NULL) ON COMMIT DROP`,
    );
    await exec(tx, sql`INSERT INTO history_ids SELECT id, uuidv7() FROM unnest(${all}) AS id`);
    await exec(
      tx,
      sql`INSERT INTO history_ids SELECT id, uuidv7() FROM transactions
          WHERE household_id = ${H} AND account_id = ANY (${withTransactions}) AND deleted_at IS NULL`,
    );

    await exec(
      tx,
      sql`INSERT INTO account_groups (id, household_id, member_id, name, sort_order)
          VALUES (${h.groupId}, ${N}, ${p.memberId}, ${`From ${copy.name}`.slice(0, 60)},
                  (SELECT coalesce(max(sort_order), 0) + 1 FROM account_groups
                   WHERE household_id = ${N} AND member_id = ${p.memberId}))
          ON CONFLICT (id) DO NOTHING`,
    );
    await exec(
      tx,
      sql`INSERT INTO accounts (id, household_id, name, official_name, type, subtype, currency,
            mask_last4, visibility, balance_mode, include_in_net_worth, is_business, sort_order,
            closed_at, history_copy_id)
          SELECT m.new, ${N}, a.name, a.official_name, a.type, a.subtype, a.currency, a.mask_last4,
                 'private', a.balance_mode, false, a.is_business, a.sort_order, now(), ${h.copyId}
          FROM accounts a JOIN history_ids m ON m.old = a.id
          WHERE a.household_id = ${H} AND a.id = ANY (${all})`,
    );
    await exec(
      tx,
      sql`INSERT INTO account_owners (account_id, member_id, household_id, share_bps)
          SELECT m.new, ${p.memberId}, ${N}, 10000 FROM history_ids m WHERE m.old = ANY (${all})`,
    );
    await exec(
      tx,
      sql`INSERT INTO account_placements (household_id, member_id, account_id, group_id, sort_order)
          SELECT ${N}, ${p.memberId}, m.new, ${h.groupId}, a.ord
          FROM unnest(${all}) WITH ORDINALITY AS a(id, ord) JOIN history_ids m ON m.old = a.id`,
    );
    await exec(
      tx,
      sql`INSERT INTO balance_snapshots (account_id, as_of, household_id, balance_minor,
            available_minor, credit_limit_minor, source)
          SELECT m.new, b.as_of, ${N}, b.balance_minor, b.available_minor, b.credit_limit_minor,
                 b.source
          FROM balance_snapshots b JOIN history_ids m ON m.old = b.account_id
          WHERE b.household_id = ${H} AND b.account_id = ANY (${all}) AND b.as_of <= ${p.today}::date`,
    );
    await exec(
      tx,
      sql`INSERT INTO transactions (id, household_id, account_id, parent_id, has_splits,
            amount_minor, currency, posted_date, authorized_date, date_override, pending,
            original_description, display_name, category_id, review_status, excluded,
            transfer_previous_category_id, transfer_external, is_settlement, is_business,
            foreign_amount_minor, foreign_currency, source, merchant_logo_id)
          SELECT m.new, ${N}, ma.new, mp.new, t.has_splits, t.amount_minor, t.currency,
                 t.posted_date, t.authorized_date, t.date_override, t.pending,
                 t.original_description, t.display_name, ${cat(sql`t.category_id`)}, 'reviewed',
                 true, ${cat(sql`t.transfer_previous_category_id`)}, t.transfer_external,
                 t.is_settlement, t.is_business, t.foreign_amount_minor, t.foreign_currency,
                 t.source, t.merchant_logo_id
          FROM transactions t
          JOIN history_ids m ON m.old = t.id
          JOIN history_ids ma ON ma.old = t.account_id
          LEFT JOIN history_ids mp ON mp.old = t.parent_id
          WHERE t.household_id = ${H} AND t.account_id = ANY (${withTransactions})
            AND t.deleted_at IS NULL`,
    );
    await exec(
      tx,
      sql`INSERT INTO transaction_tags (transaction_id, tag_id, household_id)
          SELECT m.new, (${tagMap}::jsonb ->> tt.tag_id::text)::uuid, ${N}
          FROM transaction_tags tt JOIN history_ids m ON m.old = tt.transaction_id
          WHERE tt.household_id = ${H} AND ${tagMap}::jsonb ? tt.tag_id::text
          ON CONFLICT DO NOTHING`,
    );
    // Notes: the shared one and their own, never someone else's private one.
    let notes = 0;
    for (const n of await rows<{
      transaction_id: string;
      new_id: string;
      author_member_id: string | null;
      body_enc: Buffer;
    }>(
      tx,
      sql`SELECT n.transaction_id, m.new AS new_id, n.author_member_id, n.body_enc
          FROM transaction_notes n JOIN history_ids m ON m.old = n.transaction_id
          WHERE n.household_id = ${H}
            AND (n.author_member_id IS NULL OR n.author_member_id = ${p.fromMemberId})`,
    )) {
      const author = n.author_member_id ? p.memberId : null;
      const body = await this.#crypto.decrypt(
        noteContext(H, n.transaction_id, n.author_member_id),
        n.body_enc,
      );
      await exec(
        tx,
        sql`INSERT INTO transaction_notes (id, household_id, transaction_id, author_member_id,
              body_enc, updated_by_member_id)
            VALUES (${newId()}, ${N}, ${n.new_id}, ${author},
                    ${await this.#crypto.encrypt(noteContext(N, n.new_id, author), body)},
                    ${p.memberId})`,
      );
      notes++;
    }
    const [counts] = await rows<{ transactions: number }>(
      tx,
      sql`SELECT count(*)::int AS transactions FROM transactions t JOIN history_ids m ON m.new = t.id`,
    );
    await this.#record(tx, p, 'new', {
      action: 'history_copy.made',
      targetType: 'history_copy',
      targetId: h.copyId,
      visibleToHousehold: false,
      metadata: {
        accounts: h.accounts.length,
        transactions: counts?.transactions ?? 0,
        notes,
      },
    });
  }

  /** Step 5: joint accounts stay, and their share goes to the other owners, from today. */
  async #joint(tx: Executor, p: StoredPlan): Promise<void> {
    const H = p.fromHouseholdId;
    for (const a of p.joint) {
      const before = await rows<{ member_id: string; share_bps: number }>(
        tx,
        sql`SELECT member_id, share_bps FROM account_owners WHERE account_id = ${a.id} AND household_id = ${H}`,
      );
      if (!before.some((o) => o.member_id === p.fromMemberId)) continue;
      await replaceOwners(tx, {
        householdId: H,
        accountId: a.id,
        before: before.map((o) => ({ memberId: o.member_id, shareBps: o.share_bps })),
        after: a.owners,
        from: 'today',
        today: p.today,
      });
      // What they'd agreed to put in, and their own arrangement of it, go with them.
      await exec(
        tx,
        sql`DELETE FROM funding_targets WHERE account_id = ${a.id} AND member_id = ${p.fromMemberId}`,
      );
      await this.#record(tx, p, 'old', {
        action: 'account.owners_changed',
        targetType: 'account',
        targetId: a.id,
        accountId: a.id,
        metadata: { reason: 'member_moved_out' },
        changes: {
          before: { owners: before.map((o) => ({ memberId: o.member_id, shareBps: o.share_bps })) },
          after: { owners: a.owners },
        },
      });
    }
    if (p.joint.length === 0) {
      await this.#record(tx, p, 'new', {
        action: 'member_move.joint_accounts',
        targetType: 'household',
        targetId: p.householdId,
        metadata: { accounts: 0 },
      });
    }
  }

  /**
   * Step 6: they leave, both households record it, and the owners are told. Removed by an owner
   * (#266): the household left records it as that owner's, and the person removed is told in
   * their new household, where their things now are.
   */
  async #leave(
    tx: Executor,
    p: StoredPlan,
    moveId: string,
    balances: MemberMoveBalance[],
  ): Promise<void> {
    const H = p.fromHouseholdId;
    const changes = { after: { finalSettleUp: balances } };
    const metadata = { accounts: p.accounts.length, jointAccounts: p.joint.length };
    const [remover] = p.removedByMemberId
      ? await rows<{ user_id: string | null; display_name: string }>(
          tx,
          sql`SELECT user_id, display_name FROM household_members
              WHERE id = ${p.removedByMemberId} AND household_id = ${H}`,
        )
      : [];
    if (p.removedByMemberId) {
      await new HouseholdActivity(
        tx,
        H,
        { kind: 'user', userId: remover?.user_id ?? null, memberId: p.removedByMemberId },
        this.#crypto,
      ).record({
        action: 'member.removed',
        targetType: 'household_member',
        targetId: p.fromMemberId,
        metadata: { ...metadata, departurePackage: true },
        changes,
      });
    } else {
      await this.#record(tx, p, 'old', {
        action: 'member.moved_out',
        targetType: 'household_member',
        targetId: p.fromMemberId,
        metadata,
        changes,
      });
    }
    await exec(
      tx,
      sql`UPDATE household_members SET left_at = now() WHERE id = ${p.fromMemberId} AND household_id = ${H}
            AND left_at IS NULL`,
    );
    await this.#record(tx, p, 'new', {
      action: 'member_move.done',
      targetType: 'member_move',
      targetId: moveId,
      metadata: p.removedByMemberId ? { removed: true } : {},
      changes,
    });
    const [who] = await rows<{ display_name: string; name: string }>(
      tx,
      sql`SELECT m.display_name, h.name FROM household_members m JOIN households h ON h.id = m.household_id
          WHERE m.id = ${p.fromMemberId}`,
    );
    const owners = await rows<{ id: string }>(
      tx,
      sql`SELECT id FROM household_members WHERE household_id = ${H} AND role = 'owner'
            AND left_at IS NULL AND user_id IS NOT NULL`,
    );
    const name = who?.display_name ?? 'A member';
    const household = who?.name ?? 'your household';
    if (p.removedByMemberId) {
      // The person removed: what was theirs is here (ADR 0012 §Departures item 6).
      await enqueueNotification(tx, {
        householdId: p.householdId,
        memberId: p.memberId,
        kind: 'member_removed',
        dedupeKey: `member_removed:${moveId}`,
        title: `You were removed from ${household}`,
        body: `${remover?.display_name ?? 'An owner'} removed you from ${household}. The accounts you owned alone are here, with all their history, and so is a read-only copy of what you could see there, with your settle-up.`,
        summary: 'You were removed from a household; your things are in a household of your own.',
        link: appLink(p.householdId, 'settings/members'),
      });
    }
    for (const o of owners) {
      if (o.id === p.removedByMemberId) continue;
      await enqueueNotification(tx, {
        householdId: H,
        memberId: o.id,
        kind: 'member_moved_out',
        dedupeKey: `member_moved_out:${moveId}`,
        title: p.removedByMemberId
          ? `${name} was removed from ${household}`
          : `${name} moved out of ${household}`,
        body: `${
          p.removedByMemberId ? `${remover?.display_name ?? 'An owner'} removed ${name}, who` : name
        } moved to a household of their own and took the accounts they owned alone. Joint accounts stay, with their share passed to the other owners. It’s in the household’s activity.`,
        summary: p.removedByMemberId
          ? 'Someone was removed from your household.'
          : 'Someone moved out of your household.',
        link: appLink(H, 'settings/members'),
      });
    }
  }

  /** Records activity in the household left (`old`) or the new one, as the person moving. */
  async #record(
    tx: Executor,
    p: StoredPlan,
    where: 'old' | 'new',
    input: Parameters<HouseholdActivity['record']>[0],
  ): Promise<void> {
    const householdId = where === 'old' ? p.fromHouseholdId : p.householdId;
    const memberId = where === 'old' ? p.fromMemberId : p.memberId;
    await new HouseholdActivity(
      tx,
      householdId,
      { kind: 'user', userId: p.userId, memberId },
      this.#crypto,
    ).record(input);
  }
}
