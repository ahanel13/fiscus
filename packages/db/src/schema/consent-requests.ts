// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.js';
import { accounts } from './accounts.js';
import { householdMembers, households } from './households.js';

// Consent requests (ADR 0012 §Departures item 5, #265, budgeting walkthrough D34): one member
// asking another to agree to something only that person can agree to. Row-level security:
// migration 0114.

/**
 * What's asked. A split by income (F4, D19), answered by agreeing under Shared costs
 * (`income_split_consents`); and taking a joint account along when moving out (#265, D41), one
 * request to each other owner, answered by accepting it.
 */
export const consentRequestKind = pgEnum('consent_request_kind', [
  'income_split',
  'joint_account_transfer',
]);

/** `pending` until answered, withdrawn by whoever asked, or 14 days pass (`expired`). */
export const consentRequestStatus = pgEnum('consent_request_status', [
  'pending',
  'accepted',
  'declined',
  'withdrawn',
  'expired',
]);

/** How long a request waits for an answer (ADR 0012 §Departures item 5). */
export const CONSENT_REQUEST_DAYS = 14;

/**
 * One request from one member to another. Never deleted: what was asked and how it ended stays,
 * as it does in the activity history. At most one is pending for each kind and person asked.
 */
export const consentRequests = pgTable(
  'consent_requests',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    kind: consentRequestKind().notNull(),
    requestedByMemberId: uuid().notNull(),
    /** Who's asked. */
    memberId: uuid().notNull(),
    /** The joint account a transfer is for; null for other kinds. */
    accountId: uuid(),
    status: consentRequestStatus().notNull().default('pending'),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql.raw(`(now() + interval '${CONSENT_REQUEST_DAYS} days')`)),
    /** When it stopped being pending: answered, withdrawn or expired. */
    closedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.requestedByMemberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    uniqueIndex('consent_requests_pending')
      .on(t.householdId, t.kind, t.memberId, sql`coalesce(${t.accountId}, ${t.householdId})`)
      .where(sql`${t.status} = 'pending'`),
    index().on(t.memberId),
    index().on(t.requestedByMemberId),
    check('consent_requests_not_yourself', sql`${t.requestedByMemberId} <> ${t.memberId}`),
    check('consent_requests_closed', sql`(${t.status} = 'pending') = (${t.closedAt} IS NULL)`),
    check('consent_requests_expires', sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      'consent_requests_account',
      sql`(${t.accountId} IS NULL) = (${t.kind}::text = 'income_split')`,
    ),
  ],
);
