// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.js';
import { householdMembers, households } from './households.js';

// Change batches (#205, #206, assistant walkthrough A2): each MCP call that changes transactions
// is one batch, with each transaction as it was before and its version after, so the batch can be
// put back (RevertTransactionChangeBatch), but only while nothing has changed those transactions
// since. The change itself is in the household's activity, in its own transaction (ADR 0013); this
// is what reverting needs. Only its member sees a batch (migration 0131).

export const changeBatchItemKind = pgEnum('change_batch_item_kind', ['updated', 'created']);

export const changeBatches = pgTable(
  'change_batches',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    /** The access token that made it; no foreign key, so a revoked token's batches stay. */
    accessTokenId: uuid(),
    /** The tool, e.g. `BulkRecategorizeTransactions`. */
    tool: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revertedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.householdId, t.memberId, t.createdAt),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
  ],
);

/** What a batch did to one transaction: how it was, and its version after. */
export const changeBatchItems = pgTable(
  'change_batch_items',
  {
    batchId: uuid()
      .notNull()
      .references(() => changeBatches.id, { onDelete: 'cascade' }),
    householdId: uuid().notNull(),
    /** No foreign key: a deleted transaction's item stays, and is reported as gone. */
    transactionId: uuid().notNull(),
    kind: changeBatchItemKind().notNull(),
    /** Its fields before (`TransactionSnapshot`); null for one the batch created. */
    before: jsonb().$type<Record<string, unknown>>(),
    versionAfter: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.transactionId] }), index().on(t.transactionId)],
);
