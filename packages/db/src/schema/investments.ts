// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, money } from '../columns.js';
import { accounts } from './accounts.js';
import { householdMembers, households } from './households.js';

// Investments, step 1 (#87, #142, investments walkthrough §1, I1, I4, I5, I9): securities, what
// each account holds, its lots, and its investment transactions. Quantities and prices are
// numeric(28,10) (data model §1); money is minor units. Row-level security: migration 0136.

/** What a security is (walkthrough §1). */
export const securityType = pgEnum('security_type', [
  'stock',
  'etf',
  'mutual_fund',
  'bond',
  'cash',
  'crypto',
  'option',
  'other',
]);

/**
 * What a security is for allocation (#145, investments walkthrough §2): its asset class. Set on
 * a security by the household (I7) when Fiscus's own guess isn't right, or there isn't one.
 */
export const assetClass = pgEnum('asset_class', [
  'us_stocks',
  'intl_stocks',
  'bonds',
  'cash',
  'real_estate',
  'crypto',
  'other',
]);

/** Where a row came from: the bank (Plaid), or entered by hand. */
export const investmentSource = pgEnum('investment_source', ['provider', 'manual']);

/**
 * A security, in one household. Its ticker is what prices are fetched by (#143, I16): the provider
 * sees tickers, never households. One per provider id, and one per ticker for those entered by hand.
 */
export const securities = pgTable(
  'securities',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    ticker: text(),
    name: text().notNull(),
    type: securityType().notNull(),
    currency: text().notNull(),
    /** Plaid's security_id, for one read from a bank. */
    providerSecurityId: text(),
    /** A price someone in the household set (#143, I16): it wins until it's replaced or cleared. */
    manualPrice: numeric({ precision: 28, scale: 10 }),
    manualPriceAsOf: date({ mode: 'string' }),
    /** The household's asset class and sector for it (#145, I7), over Fiscus's own. */
    assetClass: assetClass(),
    sector: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('securities_household_id_id').on(t.householdId, t.id),
    uniqueIndex('securities_provider')
      .on(t.householdId, t.providerSecurityId)
      .where(sql`${t.providerSecurityId} IS NOT NULL`),
    uniqueIndex('securities_ticker')
      .on(t.householdId, sql`upper(${t.ticker})`)
      .where(sql`${t.ticker} IS NOT NULL AND ${t.providerSecurityId} IS NULL`),
    check('securities_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 200`),
    check(
      'securities_ticker',
      sql`${t.ticker} IS NULL OR length(btrim(${t.ticker})) BETWEEN 1 AND 20`,
    ),
    check('securities_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'securities_sector',
      sql`${t.sector} IS NULL OR length(btrim(${t.sector})) BETWEEN 1 AND 60`,
    ),
  ],
);

/**
 * What an account holds of a security, now. From the bank for a synced account; for one entered by
 * hand, worked out from its investment transactions. `cost_basis_minor` is null when it isn't
 * known, never guessed (I4).
 */
export const holdings = pgTable(
  'holdings',
  {
    id: id(),
    householdId: uuid().notNull(),
    accountId: uuid().notNull(),
    securityId: uuid().notNull(),
    quantity: numeric({ precision: 28, scale: 10 }).notNull(),
    costBasisMinor: money('cost_basis_minor'),
    /** The price it was valued at, and when: the bank's, or the last trade's for a manual one. */
    price: numeric({ precision: 28, scale: 10 }),
    priceAsOf: date({ mode: 'string' }),
    source: investmentSource().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.securityId],
      foreignColumns: [securities.householdId, securities.id],
    }).onDelete('cascade'),
    uniqueIndex('holdings_account_security').on(t.accountId, t.securityId),
    index().on(t.householdId, t.securityId),
  ],
);

/** What an investment transaction is (walkthrough §1: buys, sells, dividends, splits, fees). */
export const investmentTransactionType = pgEnum('investment_transaction_type', [
  'buy',
  'sell',
  'dividend',
  'interest',
  'split',
  'fee',
  'transfer_in',
  'transfer_out',
  'cash',
  'other',
]);

/**
 * One investment transaction. `amount_minor` is its cash effect on the account, signed (a buy is
 * money out, negative); `quantity` its effect on the holding (a sell is negative); a split's
 * quantity is its ratio. Those entered by hand make up a manual account's holdings and lots.
 */
export const investmentTransactions = pgTable(
  'investment_transactions',
  {
    id: id(),
    householdId: uuid().notNull(),
    accountId: uuid().notNull(),
    securityId: uuid(),
    date: date({ mode: 'string' }).notNull(),
    type: investmentTransactionType().notNull(),
    quantity: numeric({ precision: 28, scale: 10 }),
    price: numeric({ precision: 28, scale: 10 }),
    amountMinor: money('amount_minor').notNull(),
    feesMinor: money('fees_minor').notNull().default(0),
    description: text(),
    source: investmentSource().notNull(),
    /** Plaid's investment_transaction_id, for one read from a bank. */
    providerTransactionId: text(),
    createdByMemberId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.securityId],
      foreignColumns: [securities.householdId, securities.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.createdByMemberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('set null'),
    uniqueIndex('investment_transactions_provider')
      .on(t.accountId, t.providerTransactionId)
      .where(sql`${t.providerTransactionId} IS NOT NULL`),
    index().on(t.accountId, t.date),
    check(
      'investment_transactions_security',
      sql`${t.securityId} IS NOT NULL OR ${t.type} IN ('interest', 'fee', 'cash', 'other')`,
    ),
    check(
      'investment_transactions_quantity',
      sql`${t.type} NOT IN ('buy', 'sell', 'split', 'transfer_in', 'transfer_out') OR ${t.quantity} IS NOT NULL`,
    ),
  ],
);

/**
 * A lot: shares bought together, and what's left of them after sells, first in, first out (I5).
 * Worked out from a manual account's transactions; a synced account's basis comes from the bank.
 */
export const lots = pgTable(
  'lots',
  {
    id: id(),
    householdId: uuid().notNull(),
    accountId: uuid().notNull(),
    securityId: uuid().notNull(),
    /** The buy (or transfer in) it came from. */
    transactionId: uuid().notNull(),
    acquiredOn: date({ mode: 'string' }).notNull(),
    quantity: numeric({ precision: 28, scale: 10 }).notNull(),
    remaining: numeric({ precision: 28, scale: 10 }).notNull(),
    /** What the whole lot cost, fees included; null when it isn't known. */
    costMinor: money('cost_minor'),
  },
  (t) => [
    foreignKey({
      columns: [t.householdId, t.accountId],
      foreignColumns: [accounts.householdId, accounts.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.securityId],
      foreignColumns: [securities.householdId, securities.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.transactionId],
      foreignColumns: [investmentTransactions.id],
    }).onDelete('cascade'),
    index().on(t.accountId, t.securityId),
    check('lots_remaining', sql`${t.remaining} >= 0 AND ${t.remaining} <= ${t.quantity}`),
  ],
);

/**
 * Daily closing prices (#143, I16), for every ticker any household holds, from the server's price
 * provider. Not any household's: the provider sees tickers, never households, and so does this
 * table. Only the worker writes it (fiscus_record_prices, migration 0137); everyone reads it.
 */
export const prices = pgTable(
  'prices',
  {
    /** Upper-case ticker. */
    symbol: text().notNull(),
    asOf: date({ mode: 'string' }).notNull(),
    close: numeric({ precision: 28, scale: 10 }).notNull(),
    currency: text(),
    provider: text().notNull(),
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('prices_symbol_as_of').on(t.symbol, t.asOf),
    check(
      'prices_symbol',
      sql`${t.symbol} = upper(${t.symbol}) AND length(${t.symbol}) BETWEEN 1 AND 20`,
    ),
    check('prices_close', sql`${t.close} >= 0`),
  ],
);

/**
 * US-listed symbols and their names, to suggest while typing a ticker (#142): Nasdaq's symbol
 * directory (every exchange-listed stock and ETF), downloaded weekly by the worker, and what
 * Finnhub's symbol search found for what's not in it (mutual funds). Not any household's, like
 * prices: public names, read by everyone. Written only through fiscus_record_symbols (the worker)
 * and fiscus_remember_symbols (the api, Finnhub's finds; never over Nasdaq's), migration 0142.
 */
export const symbolDirectory = pgTable(
  'symbol_directory',
  {
    /** Upper-case ticker. */
    symbol: text().primaryKey(),
    name: text().notNull(),
    kind: text().notNull(),
    source: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'symbol_directory_symbol',
      sql`${t.symbol} = upper(${t.symbol}) AND length(${t.symbol}) BETWEEN 1 AND 20`,
    ),
    check('symbol_directory_name', sql`length(${t.name}) BETWEEN 1 AND 300`),
    check('symbol_directory_kind', sql`${t.kind} IN ('stock', 'etf', 'fund', 'other')`),
    check('symbol_directory_source', sql`${t.source} IN ('nasdaq', 'finnhub')`),
  ],
);
