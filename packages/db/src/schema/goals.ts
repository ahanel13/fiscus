// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { bytea, id, money, timestamps, versioning } from '../columns.js';
import { accounts } from './accounts.js';
import { householdMembers, households } from './households.js';
import { transactions } from './ledger.js';

// Goals (#131; goals walkthrough, goals and budgets G1–G22). A savings goal draws on accounts by
// claims: part of a balance, as a fixed amount or a percentage (G2). Progress is the claims added
// up, never stored. A pay-down goal is on one loan or card (G9, #134): its target is what was owed
// when it began, and progress is how far the balance has come down. Every change to a claim is kept with its reason (G17). Row-level security:
// migration 0088.

export const goalKind = pgEnum('goal_kind', ['save', 'pay_down']);

export const goals = pgTable(
  'goals',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** Whose (G15): null for the household's (Ours), or the member whose own it is (Mine). */
    memberId: uuid(),
    kind: goalKind().notNull().default('save'),
    name: text().notNull(),
    targetMinor: money('target_minor').notNull(),
    /** Optional: without a date there's no status, just progress (walkthrough §4). */
    targetDate: date({ mode: 'string' }),
    /** The monthly plan (G16); also its budget line's amount, once budgets have goal lines. */
    planMinor: money('plan_minor'),
    /**
     * Its expected yearly growth rate in basis points (#140): its percentage claims grow at it in
     * "on track" and the projection (G18). 5% unless changed.
     */
    growthBps: integer().notNull().default(500),
    /** Priority (G19): lower comes first; the highest number gives way to a shortfall first. */
    position: integer().notNull().default(0),
    /** Its look: an icon (lucide's name) on a color, `#rrggbb`; null for the default. */
    icon: text(),
    color: text(),
    /** A photo instead, a small square the browser made, served from Fiscus's own origin. */
    image: bytea('image'),
    imageType: text(),
    imageUpdatedAt: timestamp({ withTimezone: true }),
    /** Put away: its claims ended, and what they were worth then is kept to show. */
    archivedAt: timestamp({ withTimezone: true }),
    archivedProgressMinor: bigint({ mode: 'number' }),
    /** Pay down: the loan or card, and its rate and minimum as entered when the bank doesn't say. */
    accountId: uuid(),
    aprBps: integer(),
    minimumMinor: money('minimum_minor'),
    /**
     * The day of the month its minimum is due, as entered, for a debt the bank gives no due date
     * for: the minimum is then a bill from the goal (G9, goals walkthrough G23). Migration 0118.
     */
    dueDay: smallint(),
    ...versioning(),
    ...timestamps(),
  },
  (t) => [
    unique('goals_household_id_id').on(t.householdId, t.id),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    index().on(t.householdId),
    index().on(t.memberId),
    index().on(t.accountId),
    check('goals_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check('goals_target', sql`${t.targetMinor} > 0`),
    check('goals_plan', sql`${t.planMinor} IS NULL OR ${t.planMinor} >= 0`),
    check('goals_debt', sql`(${t.kind} = 'pay_down') = (${t.accountId} IS NOT NULL)`),
    check('goals_apr', sql`${t.aprBps} IS NULL OR ${t.aprBps} BETWEEN 0 AND 10000`),
    check('goals_growth', sql`${t.growthBps} BETWEEN 0 AND 3000`),
    check('goals_minimum', sql`${t.minimumMinor} IS NULL OR ${t.minimumMinor} >= 0`),
    check(
      'goals_due_day',
      sql`${t.dueDay} IS NULL OR (${t.kind} = 'pay_down' AND ${t.dueDay} BETWEEN 1 AND 31)`,
    ),
    check('goals_color', sql`${t.color} IS NULL OR ${t.color} ~ '^#[0-9a-f]{6}$'`),
    check(
      'goals_image',
      sql`(${t.image} IS NULL) = (${t.imageType} IS NULL) AND (${t.image} IS NULL OR octet_length(${t.image}) <= 200000)`,
    ),
  ],
);

/**
 * Part of an account's balance earmarked for a goal (G2): a fixed amount, or a percentage in basis
 * points. One per goal and account. Fixed claims are filled first; percentages share what's left
 * (G3). Only the account's owners set them (G7): the policy in 0088.
 */
export const goalClaims = pgTable(
  'goal_claims',
  {
    id: id(),
    householdId: uuid().notNull(),
    goalId: uuid().notNull(),
    accountId: uuid().notNull(),
    amountMinor: money('amount_minor'),
    percentBps: integer(),
    ...timestamps(),
  },
  (t) => [
    unique('goal_claims_goal_account').on(t.goalId, t.accountId),
    foreignKey({
      columns: [t.householdId, t.goalId],
      foreignColumns: [goals.householdId, goals.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    index().on(t.accountId),
    check('goal_claims_one_kind', sql`(${t.amountMinor} IS NULL) <> (${t.percentBps} IS NULL)`),
    check('goal_claims_amount', sql`${t.amountMinor} IS NULL OR ${t.amountMinor} > 0`),
    check(
      'goal_claims_percent',
      sql`${t.percentBps} IS NULL OR ${t.percentBps} BETWEEN 1 AND 10000`,
    ),
  ],
);

/**
 * A goal's monthly plan from a month on (G16): the same number as its budget line. A month without
 * a row of its own has the last one before it, as budget amounts do, so changing the plan from a
 * month never rewrites the months before. `goals.plan_minor` is this month's.
 */
export const goalPlans = pgTable(
  'goal_plans',
  {
    householdId: uuid().notNull(),
    goalId: uuid().notNull(),
    month: date({ mode: 'string' }).notNull(),
    amountMinor: money('amount_minor').notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.goalId, t.month] }),
    foreignKey({
      columns: [t.householdId, t.goalId],
      foreignColumns: [goals.householdId, goals.id],
    }).onDelete('cascade'),
    check('goal_plans_month', sql`extract(day from ${t.month}) = 1`),
    check('goal_plans_amount', sql`${t.amountMinor} >= 0`),
  ],
);

export const goalClaimReason = pgEnum('goal_claim_reason', [
  /** Set, or raised, on money already there (G11). */
  'earmarked',
  /** Lowered, or switched between amount and percentage. */
  'changed',
  /** Taken off the goal by someone. */
  'released',
  /** Gave way to a shortfall (G3, G19). */
  'gave_way',
  /** Ended with its account: closed, or no longer the owner's to claim (G8). */
  'ended',
  /** Lowered by a purchase paid from the goal (G6, G20, #139): `transaction_id` says which. */
  'spent',
  /** Given back when that purchase stopped being paid from it, as far as the account has free. */
  'returned',
]);

/**
 * Every change to a claim, with its reason (G17): progress on any date, contributions and pace
 * read this history. Kept after the claim and its account go; it goes with its goal.
 */
export const goalClaimEvents = pgTable(
  'goal_claim_events',
  {
    id: id(),
    householdId: uuid().notNull(),
    goalId: uuid().notNull(),
    accountId: uuid().notNull(),
    reason: goalClaimReason().notNull(),
    /** Who did it; null when it happened on its own (an account closing). */
    memberId: uuid(),
    amountBeforeMinor: bigint({ mode: 'number' }),
    amountAfterMinor: bigint({ mode: 'number' }),
    percentBeforeBps: integer(),
    percentAfterBps: integer(),
    /** The purchase, for `spent` and `returned` (#139). No foreign key: history outlives it. */
    transactionId: uuid(),
    /** What a `spent` or `returned` change was worth, positive: a percentage's share in money. */
    worthMinor: bigint({ mode: 'number' }),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.goalId],
      foreignColumns: [goals.householdId, goals.id],
    }).onDelete('cascade'),
    index().on(t.goalId, t.at),
  ],
);

/**
 * A purchase paid from a savings goal (G6, G14, #139): one goal per transaction. `covered_minor` is
 * what the goal's claims paid; the rest counts as ordinary spending. Seen with the goal (G15);
 * written only by fiscus_spend_from_goal() and fiscus_goal_spend_undo(), which lower and give back
 * the claims (migration 0123).
 */
export const goalSpends = pgTable(
  'goal_spends',
  {
    transactionId: uuid().primaryKey(),
    householdId: uuid().notNull(),
    goalId: uuid().notNull(),
    coveredMinor: money('covered_minor').notNull(),
    /** Who linked it; null when a rule did. */
    memberId: uuid(),
    /** The rule that linked it, if one did. No foreign key: a deleted rule leaves it be. */
    ruleId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.transactionId],
      foreignColumns: [transactions.householdId, transactions.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.goalId],
      foreignColumns: [goals.householdId, goals.id],
    }).onDelete('cascade'),
    index().on(t.goalId),
    check('goal_spends_covered', sql`${t.coveredMinor} >= 0`),
  ],
);

/**
 * What a purchase took from each of its goal's claims (G20), so unlinking gives it back: an amount,
 * and for a percentage claim the basis points that were.
 */
export const goalSpendDraws = pgTable(
  'goal_spend_draws',
  {
    transactionId: uuid()
      .notNull()
      .references(() => goalSpends.transactionId, { onDelete: 'cascade' }),
    householdId: uuid().notNull(),
    accountId: uuid().notNull(),
    amountMinor: money('amount_minor').notNull(),
    percentBps: integer(),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.accountId] }),
    check('goal_spend_draws_amount', sql`${t.amountMinor} > 0`),
    check(
      'goal_spend_draws_percent',
      sql`${t.percentBps} IS NULL OR ${t.percentBps} BETWEEN 1 AND 10000`,
    ),
  ],
);
