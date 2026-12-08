// SPDX-License-Identifier: AGPL-3.0-or-later
import { changeBatches, changeBatchItems, type Executor } from '@fiscus/db';
import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { Problem, problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';
import { TransactionsService } from '../ledger/transactions.service.js';

// Change batches (#205, #206, assistant walkthrough A2): each MCP call that changes transactions is
// a batch, with each one's fields before and its version after. Reverting puts the fields back
// through the same service the app uses (so permissions and the activity history apply), but only
// for transactions nothing has changed since; the rest are reported, never overwritten.

/** The fields a write tool changes, and a revert puts back. */
export interface TransactionSnapshot {
  version: number;
  source: 'provider' | 'import' | 'manual';
  amountMinor: number;
  authorizedDate: string;
  dateOverride: string | null;
  displayName: string;
  categoryId: string | null;
  reviewStatus: 'needs_review' | 'reviewed';
  excluded: boolean;
  isBusiness: boolean | null;
  transferExternal: boolean;
  tagIds: string[];
}

export interface RevertResult {
  changeBatchId: string;
  reverted: string[];
  /** Left as they are: changed since, gone, or not yours to change any more. */
  skipped: { transactionId: string; reason: 'changed_since' | 'gone' | 'refused' }[];
}

@Injectable()
export class ChangeBatches {
  constructor(
    private readonly scope: HouseholdScope,
    private readonly transactions: TransactionsService,
  ) {}

  /** The transactions the member can see, or these ones, as they are now. */
  async snapshot(
    ctx: HouseholdContext,
    ids?: readonly string[],
  ): Promise<Map<string, TransactionSnapshot>> {
    if (ids && ids.length === 0) return new Map();
    return this.scope.run(ctx, (tx) => snapshotIn(tx, ids));
  }

  /**
   * Records what changed between two snapshots as a batch: the transactions whose version moved,
   * and those that are new. None: no batch, and null.
   */
  async record(
    ctx: HouseholdContext,
    tool: string,
    accessTokenId: string | null,
    before: Map<string, TransactionSnapshot>,
    after: Map<string, TransactionSnapshot>,
  ): Promise<string | null> {
    const items = [...after]
      .filter(([id, a]) => before.get(id)?.version !== a.version)
      .map(([id, a]) => ({
        transactionId: id,
        kind: before.has(id) ? ('updated' as const) : ('created' as const),
        before: (before.get(id) ?? null) as Record<string, unknown> | null,
        versionAfter: a.version,
      }));
    if (items.length === 0) return null;
    const id = uuidv7();
    await this.scope.run(ctx, async (tx, activity) => {
      await tx.insert(changeBatches).values({
        id,
        householdId: ctx.householdId,
        memberId: ctx.memberId,
        accessTokenId,
        tool,
      });
      for (let i = 0; i < items.length; i += 500) {
        await tx
          .insert(changeBatchItems)
          .values(
            items
              .slice(i, i + 500)
              .map((it) => ({ ...it, batchId: id, householdId: ctx.householdId })),
          );
      }
      await activity.record({
        action: 'change_batch.recorded',
        targetType: 'change_batch',
        targetId: id,
        visibleToHousehold: false,
        metadata: { tool, transactions: items.length, via: 'mcp' },
      });
    });
    return id;
  }

  /**
   * Puts a batch back, as far as it can (A2, the walkthrough's settled open question), in one
   * database transaction (#205): a transaction that's refused rolls back to its own savepoint and is
   * listed, and the batch is marked reverted with whatever went back.
   */
  revert(ctx: HouseholdContext, batchId: string): Promise<RevertResult> {
    return this.scope.atomic(ctx, () => this.#revert(ctx, batchId));
  }

  async #revert(ctx: HouseholdContext, batchId: string): Promise<RevertResult> {
    const batch = await this.scope.run(ctx, async (tx) => {
      // Locked, so two reverts of the same batch can't both go ahead.
      const [b] = await tx
        .select()
        .from(changeBatches)
        .where(eq(changeBatches.id, batchId))
        .for('update');
      if (!b) throw problems.notFound();
      if (b.revertedAt) {
        throw new Problem(409, 'already_reverted', 'This change batch was already reverted');
      }
      const items = await tx
        .select()
        .from(changeBatchItems)
        .where(eq(changeBatchItems.batchId, batchId));
      return { b, items };
    });
    const now = await this.snapshot(
      ctx,
      batch.items.map((i) => i.transactionId),
    );
    const result: RevertResult = { changeBatchId: batchId, reverted: [], skipped: [] };
    for (const item of batch.items) {
      const current = now.get(item.transactionId);
      if (!current) {
        result.skipped.push({ transactionId: item.transactionId, reason: 'gone' });
        continue;
      }
      if (current.version !== item.versionAfter) {
        result.skipped.push({ transactionId: item.transactionId, reason: 'changed_since' });
        continue;
      }
      try {
        if (item.kind === 'created') {
          await this.transactions.remove(ctx, item.transactionId);
        } else {
          const patch = patchBack(item.before as unknown as TransactionSnapshot, current);
          if (Object.keys(patch).length > 0) {
            await this.transactions.update(ctx, item.transactionId, current.version, patch);
          }
        }
        result.reverted.push(item.transactionId);
      } catch {
        result.skipped.push({ transactionId: item.transactionId, reason: 'refused' });
      }
    }
    await this.scope.run(ctx, async (tx, activity) => {
      await tx
        .update(changeBatches)
        .set({ revertedAt: new Date() })
        .where(and(eq(changeBatches.id, batchId), isNull(changeBatches.revertedAt)));
      await activity.record({
        action: 'change_batch.reverted',
        targetType: 'change_batch',
        targetId: batchId,
        visibleToHousehold: false,
        metadata: { reverted: result.reverted.length, skipped: result.skipped.length, via: 'mcp' },
      });
    });
    return result;
  }
}

/** The update that turns `now` back into `before`: only what differs. */
function patchBack(before: TransactionSnapshot, now: TransactionSnapshot) {
  const patch: {
    displayName?: string;
    amountMinor?: number;
    date?: string | null;
    categoryId?: string | null;
    reviewStatus?: 'needs_review' | 'reviewed';
    excluded?: boolean;
    isBusiness?: boolean | null;
    tagIds?: string[];
    transferExternal?: boolean;
  } = {};
  if (before.displayName !== now.displayName) patch.displayName = before.displayName;
  if (before.amountMinor !== now.amountMinor) patch.amountMinor = before.amountMinor;
  if (before.source === 'manual') {
    if (before.authorizedDate !== now.authorizedDate) patch.date = before.authorizedDate;
  } else if (before.dateOverride !== now.dateOverride) {
    patch.date = before.dateOverride;
  }
  if (before.categoryId !== now.categoryId) patch.categoryId = before.categoryId;
  if (before.reviewStatus !== now.reviewStatus) patch.reviewStatus = before.reviewStatus;
  if (before.excluded !== now.excluded) patch.excluded = before.excluded;
  if (before.isBusiness !== now.isBusiness) patch.isBusiness = before.isBusiness;
  if (before.transferExternal !== now.transferExternal) {
    patch.transferExternal = before.transferExternal;
  }
  if ([...before.tagIds].sort().join() !== [...now.tagIds].sort().join()) {
    patch.tagIds = before.tagIds;
  }
  return patch;
}

/** As row-level security shows them to the member: one query, tags included. */
async function snapshotIn(
  tx: Executor,
  ids?: readonly string[],
): Promise<Map<string, TransactionSnapshot>> {
  const { rows } = await tx.execute<{
    id: string;
    version: number;
    source: TransactionSnapshot['source'];
    amount_minor: string;
    authorized_date: string;
    date_override: string | null;
    display_name: string;
    category_id: string | null;
    review_status: TransactionSnapshot['reviewStatus'];
    excluded: boolean;
    is_business: boolean | null;
    transfer_external: boolean;
    tag_ids: string[] | null;
  }>(
    sql`SELECT t.id, t.version, t.source, t.amount_minor::text, t.authorized_date::text,
               t.date_override::text, t.display_name, t.category_id, t.review_status, t.excluded,
               t.is_business, t.transfer_external,
               (SELECT array_agg(tt.tag_id::text ORDER BY tt.tag_id) FROM transaction_tags tt
                WHERE tt.transaction_id = t.id) AS tag_ids
        FROM transactions t
        WHERE t.deleted_at IS NULL
          ${
            ids
              ? sql`AND t.id = ANY (${sql`ARRAY[${sql.join(
                  ids.map((i) => sql`${i}`),
                  sql`, `,
                )}]::uuid[]`})`
              : sql``
          }`,
  );
  return new Map(
    rows.map((r) => [
      r.id,
      {
        version: r.version,
        source: r.source,
        amountMinor: Number(r.amount_minor),
        authorizedDate: r.authorized_date,
        dateOverride: r.date_override,
        displayName: r.display_name,
        categoryId: r.category_id,
        reviewStatus: r.review_status,
        excluded: r.excluded,
        isBusiness: r.is_business,
        transferExternal: r.transfer_external,
        tagIds: r.tag_ids ?? [],
      },
    ]),
  );
}
