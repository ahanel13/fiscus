// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';
import type { TaxTreatment } from '../tax-treatment.js';
import { type Benchmark, benchmarkSchema } from '../benchmarks.js';
import { type AssetClass, assetClassSchema, type Classification } from '../asset-classes.js';
import { ACTIVITY_TYPES } from '../imports/brokerage.js';
import { optionalRangeFields, type RangeMeta } from '../ranges.js';
import { dateWindowSchema, isoDateSchema, lensSchema } from './accounts.js';

// Investments, step 1 (#87, #142, investments walkthrough §1): securities, holdings merged by
// security across the accounts you can see (I1), cost basis from the bank or from lots, never
// guessed (I4), and investment transactions entered by hand on accounts with no bank connection.
// Quantities and prices are decimal strings, as numeric(28,10) keeps them.

export const SECURITY_TYPES = [
  'stock',
  'etf',
  'mutual_fund',
  'bond',
  'cash',
  'crypto',
  'option',
  'other',
] as const;
export const securityTypeSchema = z.enum(SECURITY_TYPES);
export type SecurityType = z.infer<typeof securityTypeSchema>;

export const INVESTMENT_TRANSACTION_TYPES = [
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
] as const;
export const investmentTransactionTypeSchema = z.enum(INVESTMENT_TRANSACTION_TYPES);
export type InvestmentTransactionType = z.infer<typeof investmentTransactionTypeSchema>;

export interface Security {
  id: string;
  ticker: string | null;
  name: string;
  type: SecurityType;
  currency: string;
}

/** One account's part of a holding (I1: where it's held). */
export interface HoldingPosition {
  accountId: string;
  accountName: string;
  quantity: string;
  costBasisMinor: number | null;
  valueMinor: number | null;
  source: 'provider' | 'manual';
}

/** A security across the accounts in view (I1). */
export interface Holding {
  security: Security;
  quantity: string;
  /** The price it's valued at, and that price's day. */
  price: string | null;
  priceAsOf: string | null;
  /**
   * Where the price came from (I16): set by hand (wins until cleared), the server's provider, the
   * bank, or the last trade; the newest of the last three when there's no manual one.
   */
  priceSource: 'manual' | 'provider' | 'bank' | 'trade' | null;
  valueMinor: number | null;
  /** Null when any position's basis isn't known (I4): gain is then unknown too. */
  costBasisMinor: number | null;
  gainMinor: number | null;
  positions: HoldingPosition[];
  /** Its asset class and sector, for allocation (#145, I6, I7). */
  classification: Classification;
}

/** GET …/investments: what you can see of every investment account (I9). */
export interface InvestmentsOverview {
  currency: string;
  /** The accounts' balances added up, as net worth counts them. */
  totalMinor: number;
  accounts: {
    id: string;
    name: string;
    balanceMinor: number | null;
    /** You see what's in it; false for one shared with you as a balance only. */
    detail: boolean;
    /** No bank connection: its trades are entered by hand. */
    manual: boolean;
    yours: boolean;
    /** Its owners, for allocation by owner (#145, I9). */
    ownerIds: string[];
    /** How it's taxed (#169): as set, or guessed from its name when `taxTreatmentGuessed`. */
    taxTreatment: TaxTreatment;
    taxTreatmentGuessed: boolean;
  }[];
  holdings: Holding[];
  /**
   * Homes and land you can see (#146): real estate in allocation, beside what's invested; not in
   * the total above or in performance.
   */
  realEstate: { id: string; name: string; balanceMinor: number | null; ownerIds: string[] }[];
  /** The household's target mix (#148, I7), whole percent by asset class; null when none. */
  target: Partial<Record<AssetClass, number>> | null;
}

const decimal = z
  .union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)])
  .transform((v) => Number(v))
  .refine((n) => Number.isFinite(n) && Math.abs(n) < 1e17, 'A number');

/** POST …/accounts/:id/investment-transactions: a trade entered by hand. */
export const createInvestmentTransactionSchema = z
  .strictObject({
    date: isoDateSchema,
    type: investmentTransactionTypeSchema,
    /** A security already in the household, or a new one by ticker and name. */
    securityId: z.uuid().optional(),
    security: z
      .strictObject({
        ticker: z.string().trim().min(1).max(20).optional(),
        name: z.string().trim().min(1).max(200),
        type: securityTypeSchema.default('stock'),
      })
      .optional(),
    /** Shares, positive; a sell or transfer out takes them away. For a split, its ratio. */
    quantity: decimal.optional(),
    price: decimal.optional(),
    /** Cash effect in minor units, signed; worked out for a buy or sell when not given. */
    amountMinor: z.number().int().optional(),
    feesMinor: z.number().int().min(0).default(0),
    description: z.string().trim().max(200).optional(),
  })
  .refine((t) => !(t.securityId && t.security), 'Name a security, or a new one, not both')
  .refine(
    (t) => ['interest', 'fee', 'cash', 'other'].includes(t.type) || t.securityId || t.security,
    { message: 'This needs a security', path: ['securityId'] },
  )
  .refine(
    (t) =>
      !['buy', 'sell', 'split', 'transfer_in', 'transfer_out'].includes(t.type) ||
      (t.quantity !== undefined && t.quantity > 0),
    { message: 'This needs a quantity above zero', path: ['quantity'] },
  );
export type CreateInvestmentTransaction = z.infer<typeof createInvestmentTransactionSchema>;

/**
 * PUT …/accounts/:id/holdings: what an account entered by hand holds now (or on `date`), as you'd
 * copy it from the brokerage. Each difference from what Fiscus has is recorded as a transfer in
 * or out on that day; securities left out are unchanged, and 0 removes one. Cash is uninvested
 * money in the account's currency, counted at face value.
 */
export const updateHoldingsSchema = z
  .strictObject({
    /** Defaults to today. */
    date: isoDateSchema.optional(),
    positions: z
      .array(
        z
          .strictObject({
            securityId: z.uuid().optional(),
            security: z
              .strictObject({
                ticker: z.string().trim().min(1).max(20).optional(),
                name: z.string().trim().min(1).max(200),
                type: securityTypeSchema.exclude(['cash']).default('stock'),
              })
              .optional(),
            quantity: decimal.refine((n) => n >= 0, 'Zero or more'),
            /**
             * Its price that day, set by hand (as "Set a price"): for a fund no provider prices,
             * like a 401(k)'s, from the statement.
             */
            price: decimal.refine((n) => n >= 0, 'Zero or more').optional(),
          })
          .refine((p) => Boolean(p.securityId) !== Boolean(p.security), {
            message: 'A security already held, or a new one',
          }),
      )
      .max(200)
      .default([]),
    /** Uninvested cash, in minor units. Left out: unchanged. */
    cashMinor: z.number().int().min(0).optional(),
  })
  .refine((u) => u.positions.length > 0 || u.cashMinor !== undefined, 'Nothing to update');
export type UpdateHoldings = z.infer<typeof updateHoldingsSchema>;
/** What a client sends: quantities and prices may be decimal strings. */
export type UpdateHoldingsInput = z.input<typeof updateHoldingsSchema>;

const statementSecuritySchema = z.strictObject({
  ticker: z.string().trim().min(1).max(20).nullable(),
  cusip: z.string().trim().max(20).nullable(),
  name: z.string().trim().min(1).max(200),
  type: securityTypeSchema.exclude(['cash']),
});
const minor = z
  .number()
  .int()
  .refine((n) => Math.abs(n) < 1e15, 'Too large');

/**
 * POST …/accounts/:id/statement (#142): one account of a brokerage's statement, as the browser
 * read it (OFX, Fidelity or Vanguard: `BrokerageStatement`), into an account entered by hand.
 * Positions say what it held on `asOf`; activity is what moved, each skipped if it's in already.
 */
export const importStatementSchema = z
  .strictObject({
    asOf: isoDateSchema.nullable(),
    positions: z
      .array(
        z.strictObject({
          security: statementSecuritySchema,
          quantity: z.number().finite().min(0),
          price: z.number().finite().min(0).nullable(),
          valueMinor: minor.nullable(),
          costBasisMinor: minor.nullable(),
        }),
      )
      .max(1000)
      .nullable(),
    cashMinor: minor.min(0).nullable(),
    activity: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(100),
          date: isoDateSchema,
          type: z.enum(ACTIVITY_TYPES),
          security: statementSecuritySchema.nullable(),
          quantity: z.number().finite().min(0).nullable(),
          price: z.number().finite().min(0).nullable(),
          amountMinor: minor,
          feesMinor: minor.min(0),
          description: z.string().max(200),
        }),
      )
      .max(20_000),
  })
  .refine((s) => s.positions === null || s.asOf !== null, {
    message: 'Positions need the day they’re for',
    path: ['asOf'],
  })
  .refine((s) => s.positions !== null || s.activity.length > 0, 'Nothing to import');
export type ImportStatement = z.infer<typeof importStatementSchema>;

/** One security's shares before and after, as Update holdings reports them. */
export interface HoldingChange {
  securityId: string;
  ticker: string | null;
  name: string;
  from: string;
  to: string;
}

/** What an import did, or with a dry run, would do. */
export interface StatementImport {
  dryRun: boolean;
  /** The activity's first and last days; null with none. */
  from: string | null;
  to: string | null;
  /** Activity added, and skipped as in already. */
  added: number;
  skipped: number;
  /** "Holdings updated" entries replaced: the activity says what happened instead. */
  replaced: number;
  /** What it held the day before the activity, worked back from the positions. */
  opening: HoldingChange[];
  /** What changed to match the positions on `asOf`: nothing, when the activity explains it all. */
  closing: HoldingChange[];
  /** What didn't add up, in words. */
  problems: string[];
}

export interface InvestmentTransaction {
  id: string;
  accountId: string;
  security: Security | null;
  date: string;
  type: InvestmentTransactionType;
  quantity: string | null;
  price: string | null;
  amountMinor: number;
  feesMinor: number;
  description: string | null;
  source: 'provider' | 'manual';
}

/** PUT …/securities/:id/price: a price set by hand (I16); it wins until it's replaced or cleared. */
export const setSecurityPriceSchema = z.strictObject({
  price: decimal.refine((n) => n >= 0, 'Zero or more'),
  asOf: isoDateSchema.optional(),
});
export type SetSecurityPrice = z.infer<typeof setSecurityPriceSchema>;

/**
 * GET …/securities/search?q=: tickers to suggest while one is typed (#142). Your household's own
 * securities first, then US-listed symbols (Nasdaq's directory), then Finnhub's search when those
 * are thin and the server has Finnhub set up.
 */
export interface SecuritySuggestion {
  ticker: string;
  name: string;
  type: SecurityType;
  /** One already in the household. */
  securityId: string | null;
  source: 'household' | 'directory' | 'finnhub';
}

export const securitySearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(40),
});

/**
 * GET …/investments/performance (#144, investments walkthrough §1, I2, I3): how the investment
 * accounts in view did over a range (ADR 0011), or one of them with `accountId`.
 */
export const investmentPerformanceQuerySchema = z
  .object({
    lens: lensSchema.default('all'),
    accountId: z.uuid().optional(),
    /** What to compare the time-weighted return with (#147). */
    benchmark: benchmarkSchema.optional(),
    ...optionalRangeFields,
  })
  .and(dateWindowSchema);
export type InvestmentPerformanceQuery = z.infer<typeof investmentPerformanceQuerySchema>;

export interface InvestmentPerformance {
  currency: string;
  /** The value at the end of the day before `measuredFrom`. */
  startValueMinor: number;
  endValueMinor: number;
  /** What was put in, less what was taken out (I3): never a gain or a loss. */
  contributedMinor: number;
  /** The rest of the change: what the market did, dividends and fees included. */
  marketMinor: number;
  /** Dividends and interest entered during the range. */
  incomeMinor: number;
  /**
   * Gains realized by sells in what's measured (#144): what each brought, less what its shares
   * cost, first in, first out. Sells whose cost isn't known are left out, and counted.
   */
  realizedMinor: number;
  realizedUnknown: number;
  /** What the investments did, whatever was added or taken out (I2): 0.05 is 5%. */
  timeWeighted: number | null;
  /** What the money in them earned, timing included. */
  moneyWeighted: number | null;
  /** The same a year at a time, when what's measured is a year or more. */
  annualized: { timeWeighted: number | null; moneyWeighted: number | null } | null;
  /**
   * The first day measured: the range's, or the first day anything was held when that's later.
   * The returns are over the time from it; a yearly one only when that's a year or more.
   */
  measuredFrom: string;
  /**
   * The benchmark asked for (#147), over the same days: its return from `from` (the measured
   * start, or the day the server's prices for it start, when that's later) through the end.
   * Null when none was asked for, or there are no prices for it yet.
   */
  benchmark: { name: Benchmark; label: string; from: string; return: number } | null;
  /** The value, and the start value plus what was put in since: the chart's two lines. */
  series: { asOf: string; valueMinor: number; contributedMinor: number }[];
  range: RangeMeta;
  /**
   * Accounts in view left out: shared as a balance only (I9), in another currency (#43), or with
   * no holdings entered: only an account valued from its holdings says what was put in.
   */
  leftOut: { balanceOnly: number; otherCurrency: number; noHoldings: number };
}

/**
 * PUT …/securities/:id/classification (#145, I7): the household's asset class and sector for a
 * security, over Fiscus's own; null goes back to Fiscus's. It applies to every security in the
 * household with its ticker.
 */
export const setClassificationSchema = z.strictObject({
  assetClass: assetClassSchema.nullable(),
  sector: z.string().trim().min(1).max(60).nullable(),
});
export type SetClassification = z.infer<typeof setClassificationSchema>;
