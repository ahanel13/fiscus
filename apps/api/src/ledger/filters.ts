// SPDX-License-Identifier: AGPL-3.0-or-later
import { transactions } from '@fiscus/db';
import type { transactionFilterFields } from '@fiscus/shared';
import { and, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

export type LedgerFilters = z.infer<z.ZodObject<typeof transactionFilterFields>>;

/**
 * Which transactions a list or a report is narrowed to. The Transactions page and the reports use
 * the same ones, so the rows behind a report's number add up to it (reports walkthrough R6).
 */
export const ledgerFilters = (q: LedgerFilters): (SQL | undefined)[] => [
  q.accounts ? inArray(transactions.accountId, q.accounts) : undefined,
  q.categories
    ? or(
        inArray(transactions.categoryId, q.categories),
        // Having no category is being Uncategorized.
        and(
          isNull(transactions.categoryId),
          sql`EXISTS (SELECT 1 FROM categories c WHERE c.system_key = 'uncategorized'
                      AND c.id = ANY(${sql.param(q.categories)}::uuid[]))`,
        ),
      )
    : undefined,
  q.tags
    ? sql`EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = ${transactions.id}
                  AND tt.tag_id = ANY(${sql.param(q.tags)}::uuid[]))`
    : undefined,
  q.untagged === 'true'
    ? sql`NOT EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = ${transactions.id})`
    : undefined,
  q.merchant !== undefined ? eq(transactions.displayName, q.merchant) : undefined,
];
