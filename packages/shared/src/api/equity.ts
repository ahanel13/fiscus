// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';
import { isoDateSchema } from './accounts.js';

// Equity compensation (#149, investments walkthrough §4, I10, I11): grants entered by hand from the
// grant letter, each its holder's, shown to the household only when shared. What's vested, what
// isn't and what's coming are worked out from the schedule at today's price. Unvested equity
// isn't net worth (I11): it's shown beside it.

export const GRANT_TYPES = ['rsu', 'iso', 'nso', 'rsa', 'espp'] as const;
export const grantTypeSchema = z.enum(GRANT_TYPES);
export type GrantTypeName = z.infer<typeof grantTypeSchema>;
export const GRANT_TYPE_LABELS: Record<GrantTypeName, string> = {
  rsu: 'RSU',
  iso: 'ISO (incentive stock options)',
  nso: 'NSO (non-qualified stock options)',
  rsa: 'RSA (restricted stock award)',
  espp: 'ESPP',
};
export const VEST_FREQUENCIES = ['monthly', 'quarterly', 'yearly'] as const;

const positive = z.number().finite().positive().max(1e12);
const price = z.number().finite().min(0).max(1e9);

const grantFields = {
  type: grantTypeSchema,
  company: z.string().trim().min(1).max(120),
  ticker: z.string().trim().min(1).max(20).nullable(),
  shares: positive,
  grantDate: isoDateSchema,
  /** An option's exercise price, or ESPP's purchase price, per share. */
  strikePrice: price.nullable(),
  /** A price per share set by hand, for a company with no ticker. */
  price: price.nullable(),
  vestStart: isoDateSchema,
  cliffMonths: z.number().int().min(0).max(240),
  vestMonths: z.number().int().min(1).max(240),
  frequency: z.enum(VEST_FREQUENCIES),
  /** Shown to the household, read-only; otherwise yours alone. */
  shared: z.boolean(),
};

/** POST …/equity: a grant, yours. */
export const createGrantSchema = z
  .strictObject({
    ...grantFields,
    ticker: grantFields.ticker.default(null),
    strikePrice: grantFields.strikePrice.default(null),
    price: grantFields.price.default(null),
    cliffMonths: grantFields.cliffMonths.default(0),
    shared: grantFields.shared.default(false),
  })
  .refine((g) => g.cliffMonths <= g.vestMonths, {
    message: 'The cliff can’t be longer than the vesting',
    path: ['cliffMonths'],
  });
export type CreateGrant = z.infer<typeof createGrantSchema>;

/** PATCH …/equity/:id: what changes. */
export const updateGrantSchema = z
  .strictObject(grantFields)
  .partial()
  .refine((g) => Object.keys(g).length > 0, 'Nothing to change');
export type UpdateGrant = z.infer<typeof updateGrantSchema>;

export interface EquityGrant {
  id: string;
  memberId: string;
  /** It's yours: you can change it. */
  yours: boolean;
  type: GrantTypeName;
  company: string;
  ticker: string | null;
  shares: string;
  grantDate: string;
  strikePrice: string | null;
  price: string | null;
  currency: string;
  vestStart: string;
  cliffMonths: number;
  vestMonths: number;
  frequency: (typeof VEST_FREQUENCIES)[number];
  shared: boolean;
  /** The price it's valued at, and its day: the server's close, or the one set by hand. */
  valuedAt: { price: string; asOf: string | null } | null;
  vestedShares: string;
  unvestedShares: string;
  /** At today's price; null with no price. Options at their spread, never below zero. */
  vestedMinor: number | null;
  unvestedMinor: number | null;
  /** Every vest, oldest first. */
  vests: { date: string; shares: string }[];
}

/** GET …/equity: the grants you can see, and what's coming. */
export interface EquityOverview {
  currency: string;
  grants: EquityGrant[];
  /** Added up across the grants in the household's currency that have a price. */
  vestedMinor: number;
  /** Not net worth (I11): shown beside it. */
  unvestedMinor: number;
  /** The next twelve months' vests, soonest first, at today's price. */
  upcoming: {
    grantId: string;
    company: string;
    date: string;
    shares: string;
    valueMinor: number | null;
  }[];
}
