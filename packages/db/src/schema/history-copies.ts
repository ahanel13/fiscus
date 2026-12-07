// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.js';
import { householdMembers, households } from './households.js';

// The read-only copy a departure takes (#257, ADR 0012 §Departures item 2, budgeting walkthrough
// D38): what the person leaving could see in the household they left, on the day they left. It
// lives in their new household and only they see it. The accounts they could see are copied as
// closed accounts that point here (`accounts.history_copy_id`); the shared budget, shared goals,
// their settle-up ledger and purchases attributed to them are its `statement`. Nobody can change
// any of it (triggers in migration 0127); its member can delete the whole copy, which takes its
// accounts with it.

/** A departure's statement, as the household showed it that day (`DepartureStatement`, shared). */
export type HistoryStatement = Record<string, unknown>;

export const historyCopies = pgTable(
  'history_copies',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** Whose it is: the person who left, in their new household. */
    memberId: uuid().notNull(),
    /**
     * The move that made it. No foreign key: it's kept if the move's row goes, and a copy that
     * moves on with its person (moving out again) leaves the move behind.
     */
    moveId: uuid(),
    /** The household it's from, by name as it was that day: it isn't theirs to look up any more. */
    fromHouseholdName: text().notNull(),
    /** The day they left, in that household's time zone. Nothing after it is in the copy. */
    asOf: date({ mode: 'string' }).notNull(),
    statement: jsonb().$type<HistoryStatement>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Target of accounts' composite key: a copy's accounts are in its household.
    unique('history_copies_household_id_id').on(t.householdId, t.id),
    index().on(t.householdId, t.memberId),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
  ],
);
