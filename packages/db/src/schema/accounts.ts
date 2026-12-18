// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { bytea, id, money, timestamps, versioning } from '../columns.js';
import { institutions } from './connections.js';
import { historyCopies } from './history-copies.js';
import { householdMembers, households } from './households.js';

// Accounts, ownership, and balances (data model §3.3, docs/design/accounts-and-visibility.md).
// Visibility is enforced by row-level security through fiscus_account_access() (migration 0010).

export const accountType = pgEnum('account_type', [
  'depository',
  'credit',
  'loan',
  'investment',
  'property',
  'vehicle',
  'crypto',
  'other',
]);
/** How it's taxed (#169, ADR 0010 §2); null until set, when it's guessed from its type and name. */
export const taxTreatment = pgEnum('tax_treatment', [
  'taxable',
  'traditional',
  'roth',
  'hsa',
  'pension',
  'cash',
  'property',
  'debt',
]);
export const accountVisibility = pgEnum('account_visibility', [
  'full',
  'view_only',
  'balance_only',
  'private',
]);
/** What a member may see of an account, lowest first, so levels compare with < and >. */
export const accountAccessLevel = pgEnum('account_access_level', [
  'balance_only',
  'view_only',
  'full',
  'owner',
]);
/** How a manual balance moves: with transactions (bank-style) or set by hand (house, car). */
export const balanceMode = pgEnum('balance_mode', ['transactions', 'value']);
/**
 * Where a balance came from. `holdings`: an investment account entered by hand, valued from its
 * holdings at each day's prices (#142).
 */
export const balanceSource = pgEnum('balance_source', [
  'provider',
  'computed',
  'manual',
  'holdings',
]);

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /**
     * The bank connection it syncs from (#78); null = manual or import-only. Disconnecting clears
     * it but keeps `providerAccountId`, so reconnecting can suggest linking it back (D14).
     * Its foreign key to connections `(household_id, id)` is in migration 0093 (#409), which
     * clears it when the connection is deleted.
     */
    connectionId: uuid(),
    providerAccountId: text(),
    /**
     * The bank it's at, when its connection isn't one bank (#613): a SimpleFIN token covers
     * several. Shown instead of the connection's; null uses the connection's.
     */
    institutionId: uuid().references(() => institutions.id, { onDelete: 'set null' }),
    /** The first day sync asks the provider for (D6): 90 days back, or before its history ends. */
    syncFrom: date({ mode: 'string' }),
    name: text().notNull(),
    officialName: text(),
    type: accountType().notNull(),
    subtype: text(),
    taxTreatment: taxTreatment(),
    currency: char({ length: 3 }).notNull(),
    maskLast4: char({ length: 4 }),
    /** Full account number, encrypted with the household key; owners only. */
    accountNumberEnc: bytea('account_number_enc'),
    visibility: accountVisibility().notNull(),
    balanceMode: balanceMode().notNull(),
    includeInNetWorth: boolean().notNull().default(true),
    isBusiness: boolean().notNull().default(false),
    sortOrder: integer().notNull().default(0),
    /**
     * Who reviews its transactions (#45); null = everyone who can categorize them. Owners or, when
     * it's shared in full, anyone in the household (checked in migration 0083).
     */
    reviewerMemberId: uuid(),
    notesEnc: bytea('notes_enc'),
    closedAt: timestamp({ withTimezone: true }),
    /**
     * Set on a read-only copy a departure took (#257, D38): an account its person could see in the
     * household they left. Closed, outside net worth, its transactions excluded, and nobody can
     * change it or what's on it (migration 0127). Deleting the copy deletes it.
     */
    historyCopyId: uuid(),
    /**
     * A home's address, encrypted with the household key (#152, investments walkthrough §5, I15):
     * what the server's valuation provider is asked about, and nothing else. Owners only.
     */
    addressEnc: bytea('address_enc'),
    /**
     * How a value set by hand moves between updates, a year, in basis points: +300 appreciates 3%,
     * -1500 depreciates 15% (I13). Null: it stays as set.
     */
    valueTrendBps: integer(),
    /** The provider's last estimate (I15): a suggestion, never applied on its own. */
    estimateMinor: money('estimate_minor'),
    estimateLowMinor: money('estimate_low_minor'),
    estimateHighMinor: money('estimate_high_minor'),
    estimateProvider: text(),
    estimateAt: timestamp({ withTimezone: true }),
    /** `ok`, or `not_found` when the provider had no estimate for the address. */
    estimateStatus: text(),
    /** When the worker asks next; null: never (no address). */
    estimateDueAt: timestamp({ withTimezone: true }),
    ...versioning(),
    ...timestamps(),
  },
  (t) => [
    check(
      'accounts_value_trend',
      sql`${t.valueTrendBps} IS NULL OR ${t.valueTrendBps} BETWEEN -5000 AND 5000`,
    ),
    check(
      'accounts_estimate_status',
      sql`${t.estimateStatus} IS NULL OR ${t.estimateStatus} IN ('ok', 'not_found')`,
    ),
    // Target of the composite foreign keys below: children can't cross households.
    unique('accounts_household_id_id').on(t.householdId, t.id),
    uniqueIndex('accounts_provider_account')
      .on(t.connectionId, t.providerAccountId)
      .where(sql`${t.connectionId} IS NOT NULL AND ${t.providerAccountId} IS NOT NULL`),
    index().on(t.householdId, t.sortOrder),
    foreignKey({
      columns: [t.householdId, t.reviewerMemberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }),
    foreignKey({
      columns: [t.householdId, t.historyCopyId],
      foreignColumns: [historyCopies.householdId, historyCopies.id],
    }).onDelete('cascade'),
    index()
      .on(t.historyCopyId)
      .where(sql`${t.historyCopyId} IS NOT NULL`),
    check('accounts_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('accounts_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
  ],
);

/** Who owns an account, and in what shares (basis points summing to 10 000; ADR 0006 §2). */
export const accountOwners = pgTable(
  'account_owners',
  {
    accountId: uuid().notNull(),
    memberId: uuid().notNull(),
    householdId: uuid().notNull(),
    shareBps: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.memberId] }),
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }),
    index().on(t.memberId),
    check('account_owners_share', sql`${t.shareBps} BETWEEN 1 AND 10000`),
  ],
);

/**
 * Who owned an account before its current owners (#447). A transaction with no attribution of its
 * own is for whoever owned its account on its date (`fiscus_owners_on()`, migration 0056): a
 * period here when one covers the date, else today's `account_owners`. Changing owners "from
 * today" closes the current owners into a period ending today; "including its history" clears
 * them, so the new owners count for every date. Who can see an account still follows today's
 * owners alone.
 */
export const accountOwnerPeriods = pgTable(
  'account_owner_periods',
  {
    accountId: uuid().notNull(),
    memberId: uuid().notNull(),
    householdId: uuid().notNull(),
    shareBps: integer().notNull(),
    /** Null: from the account's beginning. */
    validFrom: date({ mode: 'string' }),
    /** The first day the next owners count from. Today's owners count from the latest one. */
    validUntil: date({ mode: 'string' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.validUntil, t.memberId] }),
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }),
    index().on(t.memberId),
    check('account_owner_periods_share', sql`${t.shareBps} BETWEEN 1 AND 10000`),
    check(
      'account_owner_periods_dates',
      sql`${t.validFrom} IS NULL OR ${t.validFrom} < ${t.validUntil}`,
    ),
  ],
);

/** One balance per account per day (end of day, household time zone; ADR 0011). */
export const balanceSnapshots = pgTable(
  'balance_snapshots',
  {
    accountId: uuid().notNull(),
    asOf: date({ mode: 'string' }).notNull(),
    householdId: uuid().notNull(),
    balanceMinor: money('balance_minor').notNull(),
    availableMinor: money('available_minor'),
    creditLimitMinor: money('credit_limit_minor'),
    source: balanceSource().notNull(),
    /**
     * The import it came from (shown as "from Monarch"; reverting removes it). The foreign key to
     * import_batches is declared in migration 0017, which avoids a cycle between schema files.
     */
    importBatchId: uuid(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.asOf] }),
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    index().on(t.householdId, t.asOf),
    index().on(t.importBatchId),
  ],
);

/**
 * A card's or loan's statement details, from the provider (#86; Plaid's `/liabilities/get`).
 * SimpleFIN doesn't report them, so most accounts have none. Unlike the balance, visible at owner
 * and full access only (migration 0039).
 */
export const accountLiabilities = pgTable(
  'account_liabilities',
  {
    accountId: uuid().primaryKey(),
    householdId: uuid().notNull(),
    /** Annual rate in basis points (24.99% = 2499). */
    aprBps: integer(),
    /** The amount due, as a positive number. */
    minimumPaymentMinor: money('minimum_payment_minor'),
    nextDueDate: date({ mode: 'string' }),
    /** In Fiscus's sign: what was owed is negative. */
    lastStatementBalanceMinor: money('last_statement_balance_minor'),
    lastStatementDate: date({ mode: 'string' }),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    index().on(t.householdId),
  ],
);
