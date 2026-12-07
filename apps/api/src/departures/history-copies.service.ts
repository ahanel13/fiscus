// SPDX-License-Identifier: AGPL-3.0-or-later
import { accounts, historyCopies } from '@fiscus/db';
import type { DepartureStatement, HistoryCopy } from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { desc, eq, isNotNull, sql } from 'drizzle-orm';
import { problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';

@Injectable()
export class HistoryCopiesService {
  constructor(private readonly scope: HouseholdScope) {}

  /** Yours, newest first: row-level security shows nobody else's. */
  async list(ctx: HouseholdContext): Promise<HistoryCopy[]> {
    return this.scope.run(ctx, async (tx) => {
      const rows = await tx.select().from(historyCopies).orderBy(desc(historyCopies.createdAt));
      if (rows.length === 0) return [];
      const accs = await tx
        .select({
          id: accounts.id,
          copyId: accounts.historyCopyId,
          name: accounts.name,
          type: accounts.type,
          transactionCount: sql<number>`(SELECT count(*)::int FROM transactions t
            WHERE t.account_id = accounts.id AND t.deleted_at IS NULL AND NOT t.has_splits)`,
        })
        .from(accounts)
        .where(isNotNull(accounts.historyCopyId))
        .orderBy(accounts.sortOrder, accounts.name);
      return rows.map((r) => ({
        id: r.id,
        fromHouseholdName: r.fromHouseholdName,
        asOf: r.asOf,
        createdAt: r.createdAt.toISOString(),
        accounts: accs.filter((a) => a.copyId === r.id).map(({ copyId: _c, ...a }) => a),
        statement: r.statement as unknown as DepartureStatement,
      }));
    });
  }

  /** The whole copy, its accounts and everything on them: never a part of it. */
  async remove(ctx: HouseholdContext, copyId: string): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      const [row] = await tx
        .delete(historyCopies)
        .where(eq(historyCopies.id, copyId))
        .returning({ id: historyCopies.id, name: historyCopies.fromHouseholdName });
      if (!row) throw problems.notFound();
      await activity.record({
        action: 'history_copy.deleted',
        targetType: 'history_copy',
        targetId: row.id,
        visibleToHousehold: false,
      });
    });
  }
}
