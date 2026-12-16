// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { id } from '../columns.js';
import { householdMembers, households } from './households.js';

// Equity compensation (#149, investments walkthrough §4, I10, I11): grants entered by hand from
// the grant letter, each its holder's. Vesting follows a schedule (a cliff, then monthly,
// quarterly or yearly); what's vested and what isn't is worked out from it each day. Unvested
// equity isn't net worth (I11). Row-level security: migration 0149.

export const equityGrantType = pgEnum('equity_grant_type', ['rsu', 'iso', 'nso', 'rsa', 'espp']);
export const vestFrequency = pgEnum('vest_frequency', ['monthly', 'quarterly', 'yearly']);

export const equityGrants = pgTable(
  'equity_grants',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** Whose grant: theirs to change; others see it only when it's shared. */
    memberId: uuid().notNull(),
    type: equityGrantType().notNull(),
    company: text().notNull(),
    /** What it's priced by, when the company is listed. */
    ticker: text(),
    shares: numeric({ precision: 28, scale: 10 }).notNull(),
    grantDate: date({ mode: 'string' }).notNull(),
    /** An option's exercise price, or ESPP's purchase price, per share. */
    strikePrice: numeric({ precision: 28, scale: 10 }),
    /** A price per share set by hand: for a company with no ticker, or to override it. */
    price: numeric({ precision: 28, scale: 10 }),
    currency: text().notNull(),
    vestStart: date({ mode: 'string' }).notNull(),
    /** Months before anything vests; then what would have vested by then vests at once. */
    cliffMonths: smallint().notNull().default(0),
    /** Months until it's all vested. */
    vestMonths: smallint().notNull(),
    frequency: vestFrequency().notNull(),
    /** Shown to the household (read-only); otherwise its holder's alone. */
    shared: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** A grant removed is kept as a tombstone (ADR 0013). */
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    index().on(t.householdId, t.memberId),
    check('equity_grants_company', sql`length(btrim(${t.company})) BETWEEN 1 AND 120`),
    check(
      'equity_grants_ticker',
      sql`${t.ticker} IS NULL OR length(btrim(${t.ticker})) BETWEEN 1 AND 20`,
    ),
    check('equity_grants_shares', sql`${t.shares} > 0`),
    check(
      'equity_grants_prices',
      sql`coalesce(${t.strikePrice}, 0) >= 0 AND coalesce(${t.price}, 0) >= 0`,
    ),
    check('equity_grants_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'equity_grants_schedule',
      sql`${t.vestMonths} BETWEEN 1 AND 240 AND ${t.cliffMonths} BETWEEN 0 AND ${t.vestMonths}`,
    ),
  ],
);
