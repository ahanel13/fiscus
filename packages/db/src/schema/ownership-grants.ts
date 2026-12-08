// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.js';
import { householdMembers, households } from './households.js';
import { users } from './identity.js';

// Admin ownership recovery (#268, ADR 0012 §Departures item 7, ADM-04): the instance admin makes a
// member an owner, with a reason, when the instance setting allows it. The admin records the grant
// (fiscus_admin_grant_ownership, migration 0135); the worker applies it, in the household's
// activity as the admin's, and tells every member. Never deleted.
export const ownershipGrants = pgTable(
  'ownership_grants',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    grantedByUserId: uuid()
      .notNull()
      .references(() => users.id),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When the worker applied it, or found it couldn't. */
    appliedAt: timestamp({ withTimezone: true }),
    /** `granted`, or why not: `not_member`, `already_owner`, `recovery_off`. */
    outcome: text(),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    uniqueIndex('ownership_grants_pending')
      .on(t.householdId)
      .where(sql`${t.appliedAt} IS NULL`),
    check('ownership_grants_applied', sql`(${t.appliedAt} IS NULL) = (${t.outcome} IS NULL)`),
    check('ownership_grants_reason', sql`length(btrim(${t.reason})) BETWEEN 10 AND 500`),
  ],
);
