// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';
import { optionalRangeFields, type RangeMeta } from '../ranges.js';
import { type TaxTreatment, taxTreatmentSchema } from '../tax-treatment.js';
import { currencyCodeSchema, type FinanceStyle } from './households.js';

// Accounts, ownership, visibility, balances, and net worth
// (docs/design/accounts-and-visibility.md, ADR 0006, permissions §3 and §4.2).

export const accountTypeSchema = z.enum([
  'depository',
  'credit',
  'loan',
  'investment',
  'property',
  'vehicle',
  'crypto',
  'other',
]);
export type AccountType = z.infer<typeof accountTypeSchema>;

export const accountVisibilitySchema = z.enum(['full', 'view_only', 'balance_only', 'private']);
export type AccountVisibility = z.infer<typeof accountVisibilitySchema>;

/** What the viewer may do with an account, lowest first. */
export type AccessLevel = 'balance_only' | 'view_only' | 'full' | 'owner';

export const balanceModeSchema = z.enum(['transactions', 'value']);
export type BalanceMode = z.infer<typeof balanceModeSchema>;

/** Whose money a view shows (ADR 0006 §5): always intersected with what the viewer can see. */
export const lensSchema = z.union([
  z.enum(['all', 'me', 'shared']),
  z.templateLiteral(['member:', z.uuid()]),
]);
export type Lens = z.infer<typeof lensSchema>;

/** A calendar date, "YYYY-MM-DD". */
export const isoDateSchema = z.iso.date();

/** Money in integer minor units (cents), never a float (API conventions §2). */
export const minorUnitsSchema = z
  .number()
  .int()
  .refine(Number.isSafeInteger, 'Amount is too large');

const ownersSchema = z
  .array(
    z.object({
      memberId: z.uuid(),
      /** Basis points (1–10 000). Omit on every owner for an equal split. */
      shareBps: z.number().int().min(1).max(10000).optional(),
    }),
  )
  .min(1)
  .max(20)
  .refine((o) => new Set(o.map((x) => x.memberId)).size === o.length, 'Each owner once')
  .refine(
    (o) => o.every((x) => x.shareBps === undefined) || o.every((x) => x.shareBps !== undefined),
    'Give a share for every owner, or for none (equal split)',
  )
  .refine(
    (o) =>
      o[0]?.shareBps === undefined || o.reduce((sum, x) => sum + (x.shareBps ?? 0), 0) === 10000,
    'Shares must add up to 100% (10 000 basis points)',
  );
export type OwnersInput = z.infer<typeof ownersSchema>;

const accountName = z.string().trim().min(1).max(120);
const mask = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z]{4}$/, 'Four characters');
const notes = z.string().max(5000);

export const createAccountSchema = z.object({
  name: accountName,
  type: accountTypeSchema,
  subtype: z.string().trim().min(1).max(60).optional(),
  /** Defaults to the household's base currency. */
  currency: currencyCodeSchema.optional(),
  /** Defaults to the household's finance style (ADR 0006 §8). */
  visibility: accountVisibilitySchema.optional(),
  /** Defaults by type: bank-style accounts follow transactions, assets are valued by hand. */
  balanceMode: balanceModeSchema.optional(),
  /** Defaults to you alone (or everyone, in a Combined household). */
  owners: ownersSchema.optional(),
  openingBalance: z
    .object({ amountMinor: minorUnitsSchema, asOf: isoDateSchema.optional() })
    .optional(),
  mask: mask.optional(),
  notes: notes.optional(),
  includeInNetWorth: z.boolean().optional(),
  isBusiness: z.boolean().optional(),
});

export const updateAccountSchema = z
  .object({
    name: accountName,
    /**
     * What kind of account it is: where it's listed, and what it offers (a home's value, a
     * card's statement). An investment account with holdings stays one; a home that stops being
     * one loses its address and estimate.
     */
    type: accountTypeSchema,
    subtype: z.string().trim().min(1).max(60).nullable(),
    /** How it's taxed (#169, ADR 0010 §2); null goes back to the guess from its type and name. */
    taxTreatment: taxTreatmentSchema.nullable(),
    visibility: accountVisibilitySchema,
    balanceMode: balanceModeSchema,
    includeInNetWorth: z.boolean(),
    isBusiness: z.boolean(),
    sortOrder: z.number().int().min(0).max(1_000_000),
    /** Who reviews its transactions (#45); null = everyone who can categorize them. */
    reviewerMemberId: z.uuid().nullable(),
    mask: mask.nullable(),
    notes: notes.nullable(),
  })
  .partial()
  .strict();

/**
 * From when a change of owners counts (#447): `today` keeps earlier transactions with whoever
 * owned the account then; `always` makes the new owners count for its whole history.
 */
export const ownersFromSchema = z.enum(['today', 'always']);
export type OwnersFrom = z.infer<typeof ownersFromSchema>;

/** Combined households ("it's all ours") share the past too; the others keep it where it was. */
export const ownersFromDefault = (style: FinanceStyle): OwnersFrom =>
  style === 'combined' ? 'always' : 'today';

/** Omit `from` for the household's default (`ownersFromDefault`). */
export const setOwnersSchema = z.object({
  owners: ownersSchema,
  from: ownersFromSchema.optional(),
});
export const makeJointSchema = z.object({ from: ownersFromSchema.optional() });

export const setBalanceSchema = z.object({
  amountMinor: minorUnitsSchema,
  availableMinor: minorUnitsSchema.nullable().optional(),
  creditLimitMinor: minorUnitsSchema.nullable().optional(),
});

/** Date windows until shared time ranges land on every endpoint (#64, #65). */
export const dateWindowSchema = z
  .object({ from: isoDateSchema.optional(), to: isoDateSchema.optional() })
  .refine((w) => !w.from || !w.to || w.from <= w.to, '"from" must not be after "to"');

/** With a range, each account also carries its change over it (#353). */
export const accountsQuerySchema = z
  .object({
    lens: lensSchema.default('all'),
    include: z.enum(['open', 'closed']).default('open'),
    ...optionalRangeFields,
  })
  .and(dateWindowSchema);

export const netWorthQuerySchema = z
  .object({ lens: lensSchema.default('all'), ...optionalRangeFields })
  .and(dateWindowSchema);

/** Net worth period by period, account by account (reports walkthrough §4). */
export const netWorthReportQuerySchema = z
  .object({ lens: lensSchema.default('all'), ...optionalRangeFields })
  .extend({
    range: optionalRangeFields.range.default('last_12m'),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
  })
  .refine((q) => q.range !== 'custom' || (q.from && q.to), 'A custom range needs "from" and "to"');

export interface NetWorthReport {
  currency: string;
  range: RangeMeta;
  periods: { start: string; end: string; partial: boolean }[];
  /** Accounts that count toward net worth, weighted as the lens has them. Owing is negative. */
  accounts: {
    id: string;
    name: string;
    type: AccountType;
    /** The one member who owns it, or `shared`; null when no one does. */
    owner: string | null;
    yourShareBps: number;
    /** When its first balance is, if that's inside the range. */
    addedOn: string | null;
    /** The day before the range, and at the end of each period; null when it wasn't there. */
    beforeMinor: number | null;
    valuesMinor: (number | null)[];
  }[];
  unconverted: { currency: string; accounts: number }[];
}

export const balancesQuerySchema = z
  .object({
    ...optionalRangeFields,
    /** Also the balance in effect when the window opens, dated its first day (a chart's start). */
    opening: z.enum(['true', 'false']).default('false'),
  })
  .and(dateWindowSchema);

/**
 * How a member arranges their accounts list (#48): their own groups, in order, and their order
 * for the accounts left in their type's section. Private to them, and never changes access.
 */
export const accountLayoutSchema = z
  .object({
    groups: z
      .array(
        z.object({
          /** Absent for a new group. */
          id: z.uuid().optional(),
          name: z.string().trim().min(1).max(60),
          accountIds: z.array(z.uuid()).max(1000),
        }),
      )
      .max(50),
    ungrouped: z.array(z.uuid()).max(1000),
  })
  .refine((l) => {
    const ids = [...l.groups.flatMap((g) => g.accountIds), ...l.ungrouped];
    return new Set(ids).size === ids.length;
  }, 'An account can be in only one place')
  .refine((l) => {
    const ids = l.groups.flatMap((g) => (g.id ? [g.id] : []));
    return new Set(ids).size === ids.length;
  }, 'A group can appear only once');
export type AccountLayoutInput = z.infer<typeof accountLayoutSchema>;

export interface AccountLayout {
  groups: { id: string; name: string; accountIds: string[] }[];
  /** Accounts placed in their type's section, in order. Accounts in neither come after. */
  ungrouped: string[];
}

export interface AccountOwner {
  memberId: string;
  shareBps: number;
}

/** A bank, as its provider shows it (#423). Its logo is at `/api/v1/institutions/:id/logo`. */
export interface InstitutionSummary {
  id: string;
  name: string;
  /** `#rrggbb`, or null when the provider has none. */
  color: string | null;
  hasLogo: boolean;
}

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  /** How it's taxed, as set (#169); null when it isn't, and `guessTaxTreatment` stands in. */
  taxTreatment: TaxTreatment | null;
  currency: string;
  mask: string | null;
  visibility: AccountVisibility;
  balanceMode: BalanceMode;
  includeInNetWorth: boolean;
  isBusiness: boolean;
  sortOrder: number;
  /** Who reviews its transactions (#45); null = everyone who can categorize them. */
  reviewerMemberId: string | null;
  closedAt: string | null;
  /**
   * A read-only copy from a household you left (#257, D38): closed, outside net worth and budgets,
   * and nobody can change it or what's on it. Its copy says where it's from.
   */
  historyCopyId: string | null;
  owners: AccountOwner[];
  /** What you may do with it. Owners see everything; see permissions §3 for the rest. */
  yourAccess: AccessLevel;
  /**
   * The latest balance, if any, and the day it's for. A bank-connected account's is the bank's
   * last reported balance, so a connection that stopped syncing shows how old it is (D12).
   */
  balance: { amountMinor: number; asOf: string } | null;
  /**
   * An investment account entered by hand is valued from its holdings from its first trade on
   * (#142): that day, or null if it isn't. Balances can be entered only before it. Null to those
   * who can't see its trades.
   */
  holdingsValuedFrom: string | null;
  /**
   * Asked for with a range (#353): the balance's change from the range's start (or the first
   * balance in it) to its end. Absent without a range; null when there's no balance by its end.
   */
  change?: { amountMinor: number; from: string; to: string } | null;
  /** Shared account notes: present at `view_only` and above. */
  notes?: string | null;
  /** The bank it syncs from: present at `view_only` and above, null when it isn't connected. */
  institution?: InstitutionSummary | null;
  /**
   * A card's or loan's statement details from its bank (#86), on the account itself only (not in
   * lists): present at `full` and `owner`, null when the bank reports none (SimpleFIN never does).
   */
  liabilities?: AccountLiabilities | null;
  version: number;
}

export interface AccountLiabilities {
  /** Annual rate in basis points (24.99% = 2499). */
  aprBps: number | null;
  /** The amount due, as a positive number. */
  minimumPaymentMinor: number | null;
  nextDueDate: string | null;
  /** In Fiscus's sign: what was owed is negative. */
  lastStatementBalanceMinor: number | null;
  lastStatementDate: string | null;
  updatedAt: string;
}

/**
 * A home or car valued by hand (#152, investments walkthrough §5, I13, I15): how its value moves
 * between updates, and for a home, its address and the server's estimate.
 */
export interface AccountValuation {
  /** The yearly change, in basis points: +300 appreciates 3% a year. Null: it stays as set. */
  trendBps: number | null;
  /** A home's address; owners only (null for everyone else). */
  address: string | null;
  /** The server has a home value provider, and this account can ask it (a home). */
  canEstimate: boolean;
  /** The provider's last estimate: a suggestion, never applied on its own. */
  estimate: {
    valueMinor: number;
    lowMinor: number | null;
    highMinor: number | null;
    provider: string;
    at: string;
  } | null;
  /** `not_found`: the provider had no estimate for the address. */
  estimateStatus: 'ok' | 'not_found' | null;
  /** When it's asked next. */
  nextCheckAt: string | null;
}

/** PUT /accounts/:id/valuation: owners set a trend, and a home's address. */
export const setValuationSchema = z.strictObject({
  trendBps: z.number().int().min(-5000).max(5000).nullable().optional(),
  address: z.string().trim().min(5).max(300).nullable().optional(),
});
export type SetValuation = z.infer<typeof setValuationSchema>;

export interface BalancePoint {
  asOf: string;
  amountMinor: number;
  availableMinor: number | null;
  creditLimitMinor: number | null;
  /** `holdings`: an investment account entered by hand, valued from its holdings (#142). */
  source: 'provider' | 'computed' | 'manual' | 'holdings';
}

export interface NetWorthPoint {
  /** The bucket's last day: the value is the net worth at its end. */
  date: string;
  start: string;
  netWorthMinor: number;
  /** The period isn't over yet (ADR 0011 §3). */
  partial: boolean;
}

export interface NetWorth {
  /** Household base currency. */
  currency: string;
  assetsMinor: number;
  liabilitiesMinor: number;
  netWorthMinor: number;
  /**
   * One point per bucket (a day, unless a range and granularity say otherwise), each the last
   * balance on or before the bucket's end, carried forward (ADR 0011 §3).
   */
  series: NetWorthPoint[];
  /** The same for the comparison period, when `compare` is set. */
  comparisonSeries?: NetWorthPoint[];
  range: RangeMeta;
  /**
   * Visible accounts left out because they're in another currency. Conversion arrives with
   * multi-currency support (#43).
   */
  unconverted: { currency: string; accounts: number }[];
}
