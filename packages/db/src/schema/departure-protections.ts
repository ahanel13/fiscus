// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.js';
import { householdMembers, households } from './households.js';

// Departure protection (#258, ADR 0012 §Departures item 3, permissions HH-15, budgeting walkthrough
// D40): during a contested departure, any adult member can freeze the household's shared history
// before a date. Row-level security, and the triggers that refuse changes to it: migration 0133.

/** The longest it lasts (ADR 0012): nobody can freeze a household indefinitely. */
export const DEPARTURE_PROTECTION_DAYS = 90;

/**
 * One protection. Never deleted: who started it and how it ended stays, as in the activity
 * history. At most one is open in a household. It stops protecting on its own once the departing
 * members have all left or its 90 days are up (`fiscus_frozen_before`); the api closes it then.
 */
export const departureProtections = pgTable(
  'departure_protections',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    startedByMemberId: uuid().notNull(),
    /** Shared history dated before this day is frozen. */
    frozenBefore: date({ mode: 'string' }).notNull(),
    /** Who's leaving: once they've all left, it ends. */
    departingMemberIds: uuid().array().notNull(),
    /** The affected adults who've agreed to end it; when all have, it ends. */
    agreedMemberIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Set by the database when it starts, as is `ends_at`: nobody chooses a longer one. */
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endsAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql.raw(`(now() + interval '${DEPARTURE_PROTECTION_DAYS} days')`)),
    closedAt: timestamp({ withTimezone: true }),
    /** `departed`, `agreed` or `expired`. */
    closeReason: text(),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.startedByMemberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    uniqueIndex('departure_protections_open')
      .on(t.householdId)
      .where(sql`${t.closedAt} IS NULL`),
    check('departure_protections_departing', sql`cardinality(${t.departingMemberIds}) >= 1`),
    check(
      'departure_protections_ends',
      sql`${t.endsAt} > ${t.createdAt} AND ${t.endsAt} <= ${t.createdAt} + interval '${sql.raw(String(DEPARTURE_PROTECTION_DAYS))} days'`,
    ),
    check(
      'departure_protections_closed',
      sql`(${t.closedAt} IS NULL) = (${t.closeReason} IS NULL) AND (${t.closeReason} IS NULL OR ${t.closeReason} IN ('departed', 'agreed', 'expired'))`,
    ),
  ],
);
