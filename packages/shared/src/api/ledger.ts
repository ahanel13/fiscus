// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';
import { optionalRangeFields, type RangeMeta } from '../ranges.js';
import { isoDateSchema, lensSchema, minorUnitsSchema } from './accounts.js';

// Categories, tags, and transactions (docs/design/transactions.md, permissions §4.3–4.6).

export const categoryKindSchema = z.enum([
  'income',
  'fixed',
  'flexible',
  'non_monthly',
  'savings',
  'transfer',
]);
export type CategoryKind = z.infer<typeof categoryKindSchema>;

const label = (max: number) => z.string().trim().min(1).max(max);

/** One emoji, a flag or keycap included: a category's icon (#423), as Monarch has. */
export function isEmoji(s: string): boolean {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)];
  return (
    graphemes.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s)
  );
}
const categoryIcon = z.string().max(32).refine(isEmoji, 'One emoji');

export const createCategoryGroupSchema = z.object({ name: label(60), kind: categoryKindSchema });
export const updateCategoryGroupSchema = z
  .object({ name: label(60), kind: categoryKindSchema, sortOrder: z.number().int().min(0) })
  .partial()
  .strict();

export const createCategorySchema = z.object({
  name: label(60),
  groupId: z.uuid(),
  icon: categoryIcon.optional(),
});
export const updateCategorySchema = z
  .object({
    name: label(60),
    groupId: z.uuid(),
    icon: categoryIcon.nullable(),
    sortOrder: z.number().int().min(0),
    archived: z.boolean(),
    /** Its transactions never have another side; only for a transfer category. */
    oneSided: z.boolean(),
  })
  .partial()
  .strict();
/** Deleting a category in use moves its transactions to another (CAT-03). */
export const deleteCategoryQuerySchema = z.object({ replaceWith: z.uuid().optional() });

export interface Category {
  id: string;
  groupId: string;
  name: string;
  /** An emoji, or null for none. */
  icon: string | null;
  systemKey: 'uncategorized' | 'transfer' | 'settlement' | null;
  archived: boolean;
  /**
   * A transfer category whose transactions never have another side (a brokerage's Buy and Sell):
   * the transfer review doesn't look for one.
   */
  oneSided: boolean;
  sortOrder: number;
}
export interface CategoryGroup {
  id: string;
  name: string;
  kind: CategoryKind;
  sortOrder: number;
  categories: Category[];
}

const tagColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'A hex color like #2f6fdb');
export const createTagSchema = z.object({ name: label(40), color: tagColor });
export const updateTagSchema = z
  .object({ name: label(40), color: tagColor })
  .partial()
  .strict();
export interface Tag {
  id: string;
  name: string;
  color: string;
}

export const attributionSchema = z
  .array(z.object({ memberId: z.uuid(), shareBps: z.number().int().min(1).max(10000).optional() }))
  .max(20)
  .refine((a) => new Set(a.map((x) => x.memberId)).size === a.length, 'Each member once')
  .refine(
    (a) => a.every((x) => x.shareBps === undefined) || a.every((x) => x.shareBps !== undefined),
    'Give a share for every member, or for none (equal split)',
  )
  .refine(
    (a) => a[0]?.shareBps === undefined || a.reduce((s, x) => s + (x.shareBps ?? 0), 0) === 10000,
    'Shares must add up to 100% (10 000 basis points)',
  );
export type AttributionInput = z.infer<typeof attributionSchema>;

/** `[]` returns to inheriting from the paying account's owners. */
export const setAttributionSchema = z.object({ attribution: attributionSchema });

const description = label(200);

/** A transaction or split part of nothing means nothing; only a pending hold can be $0. */
const nonZeroAmount = (message: string) => minorUnitsSchema.refine((n) => n !== 0, message);

export const createTransactionSchema = z.object({
  accountId: z.uuid(),
  amountMinor: nonZeroAmount('Enter an amount'),
  date: isoDateSchema,
  displayName: description,
  categoryId: z.uuid().nullable().optional(),
  tagIds: z.array(z.uuid()).max(20).optional(),
  attribution: attributionSchema.optional(),
});

export const updateTransactionSchema = z
  .object({
    displayName: description,
    /** Manual transactions only (TXN-03). Never zero (only pending holds can be). */
    amountMinor: nonZeroAmount('Enter an amount'),
    /** Manual: the date. Imported: a date override, or null to go back to the bank's (#281). */
    date: isoDateSchema.nullable(),
    categoryId: z.uuid().nullable(),
    reviewStatus: z.enum(['needs_review', 'reviewed']),
    excluded: z.boolean(),
    isBusiness: z.boolean().nullable(),
    tagIds: z.array(z.uuid()).max(20),
    /** A transfer whose other side is in an account outside Fiscus (transfers.md §2). */
    transferExternal: z.boolean(),
  })
  .partial()
  .strict();

export const bulkUpdateTransactionsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
  changes: z
    .object({
      categoryId: z.uuid().nullable(),
      reviewStatus: z.enum(['needs_review', 'reviewed']),
      excluded: z.boolean(),
      transferExternal: z.boolean(),
      addTagIds: z.array(z.uuid()).max(20),
      removeTagIds: z.array(z.uuid()).max(20),
      /** Paid from this savings goal (G6, #139), or from none. */
      goalId: z.uuid().nullable(),
    })
    .partial()
    .strict()
    .refine((c) => Object.keys(c).length > 0, 'Nothing to change'),
});

export const setSplitsSchema = z.object({
  parts: z
    .array(
      z.object({
        amountMinor: nonZeroAmount('A part can’t be zero'),
        categoryId: z.uuid().nullable().optional(),
        displayName: description.optional(),
        attribution: attributionSchema.optional(),
      }),
    )
    .min(2)
    .max(50),
});

/**
 * Pays a purchase from a savings goal (goals and budgets G6, G20, #139). `accountIds` are the
 * accounts to take it from first, in order; the rest follow: bank accounts before investments,
 * the largest claim first.
 */
export const goalSpendSchema = z.object({
  goalId: z.uuid(),
  accountIds: z.array(z.uuid()).max(50).optional(),
});

/** A purchase paid from a goal: what it took from each of the goal's claims (G6, G20). */
export interface GoalSpend {
  goalId: string;
  goalName: string;
  /** What the goal paid; the rest of the purchase counts as ordinary spending. */
  coveredMinor: number;
  draws: {
    accountId: string;
    /** Null for an account you can't see: only the claim shows (G7). */
    accountName: string | null;
    amountMinor: number;
  }[];
  /** A rule paid it from the goal, not a person. */
  byRule: boolean;
}

/** What paying a purchase from a goal would do to its claims, before it's done. */
export interface GoalSpendPreview {
  goalId: string;
  coveredMinor: number;
  /** What the goal can't cover: it counts as ordinary spending. */
  uncoveredMinor: number;
  draws: {
    accountId: string;
    accountName: string | null;
    beforeMinor: number;
    afterMinor: number;
  }[];
}

export const noteSchema = z.object({ body: z.string().trim().min(1).max(5000) });

const csv = z
  .string()
  .transform((s) => s.split(',').filter(Boolean))
  .pipe(z.array(z.uuid()).max(100));

/** The columns the transactions table sorts by (#351). */
export const transactionSortSchema = z.enum(['date', 'name', 'category', 'account', 'amount']);
export type TransactionSort = z.infer<typeof transactionSortSchema>;

/** What a list of transactions, or a report, can be narrowed to. */
export const transactionFilterFields = {
  accounts: csv.optional(),
  categories: csv.optional(),
  /** Any of these. */
  tags: csv.optional(),
  untagged: z.enum(['true', 'false']).optional(),
  /** Exactly this name. */
  merchant: z.string().min(1).max(500).optional(),
};

export const transactionsQuerySchema = z.object({
  lens: lensSchema.default('all'),
  /** A preset or `custom` (with from/to); plain from/to also work on their own. */
  range: optionalRangeFields.range,
  ...transactionFilterFields,
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  minAmount: z.coerce.number().int().optional(),
  maxAmount: z.coerce.number().int().optional(),
  review: z.enum(['needs_review', 'reviewed']).optional(),
  /** Only accounts you review (#45): those with you as reviewer, or no reviewer. */
  reviewer: z.enum(['me']).optional(),
  includeExcluded: z.enum(['true', 'false']).default('true'),
  /**
   * Only what cash flow counts (reports walkthrough R6): money in, money out, or both (`any`), in
   * the household's currency. The first page then says how many there are and what they come to.
   */
  flow: z.enum(['in', 'out', 'any']).optional(),
  /** Newest first, or oldest first (the review queue). With `sort`, `direction` overrides it. */
  order: z.enum(['newest', 'oldest']).default('newest'),
  /** Ties go newest first. */
  sort: transactionSortSchema.default('date'),
  /** By default: newest first, A to Z, and the most money out first. */
  direction: z.enum(['asc', 'desc']).optional(),
  /** Holds the last row's sort value, so it's longer for names. */
  cursor: z.string().max(600).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** The list's filters, for every page at once (#162). */
export const transactionsExportQuerySchema = transactionsQuerySchema
  .omit({ cursor: true, limit: true })
  .extend({ privateNotes: z.enum(['true', 'false']).default('false') });

/** A transaction as a file has it: names, not ids. */
export interface ExportedTransaction {
  date: string;
  name: string;
  originalDescription: string;
  amountMinor: number;
  currency: string;
  /** Null when you see it only because it's for you (F1). */
  account: string | null;
  category: string;
  group: string;
  tags: string[];
  /** Who it's for. */
  people: string[];
  sharedNote: string | null;
  /** Yours, only when asked for. */
  privateNote: string | null;
  reviewed: boolean;
  excluded: boolean;
  transfer: boolean;
  pending: boolean;
}

export interface TransactionsExport {
  rows: ExportedTransaction[];
  range: RangeMeta | null;
}

export interface Transaction {
  id: string;
  /** The day it counts on (override, else posted, else authorized). */
  date: string;
  /** As the bank or file reported it. */
  reportedDate: string;
  /** A member moved it to another day (#281). */
  dateEdited: boolean;
  amountMinor: number;
  currency: string;
  displayName: string;
  originalDescription: string;
  /** The merchant's logo, at `/api/v1/merchant-logos/:id`, once fetched (#423); else null. */
  merchantLogoId: string | null;
  categoryId: string | null;
  reviewStatus: 'needs_review' | 'reviewed';
  excluded: boolean;
  pending: boolean;
  source: 'provider' | 'import' | 'manual';
  isBusiness: boolean | null;
  /**
   * The paying account, or null when you see this transaction only because it's attributed to
   * you (F1): then only `paidBy` says who paid, never which account.
   */
  account: { id: string; name: string; mask: string | null } | null;
  /** Members who own the paying account. */
  paidBy: string[];
  /** Who it's for. `inherited` = no explicit attribution, so the paying account's owners. */
  attribution: { memberId: string; shareBps: number }[];
  attributionInherited: boolean;
  tagIds: string[];
  sharedNote: string | null;
  myNote: string | null;
  parentId: string | null;
  hasSplits: boolean;
  /** The other side, when this is one leg of a transfer between accounts (#40). */
  transfer: TransferCounterpart | null;
  /** A transfer whose other side is in an account outside Fiscus: the review doesn't ask. */
  transferExternal: boolean;
  /** Paid from a savings goal (G6, #139); null when it isn't, or the goal isn't yours to see. */
  goalSpend: GoalSpend | null;
  /** What you may do with it (permissions §4.3–4.5, TXN-08). */
  can: {
    categorize: boolean;
    edit: boolean;
    attribute: boolean;
    writeSharedNote: boolean;
    /** Link it to its other leg, or unlink it: you own this leg's account. */
    transfer: boolean;
  };
  version: number;
}

/**
 * One entry in a transaction's history (TXN-11, #46). Only entries you could see in the activity
 * feed (none about an account hidden from you), plus your own private-note changes.
 */
export interface TransactionHistoryEntry {
  /** Opaque: positions in the household's history aren't exposed. */
  id: string;
  occurredAt: string;
  /** The activity's action, e.g. `transaction.updated`, `transaction.rules_applied`. */
  action: string;
  actor: TransactionHistoryActor;
  /** What changed about this transaction, field by field; `from` only when it was recorded. */
  changes: TransactionFieldChange[];
  /** What the wording needs beyond the fields: the import's format, how many parts, why. */
  detail: {
    format?: string;
    parts?: number;
    cause?: string;
    /** The account it moved into (one you can see). */
    accountId?: string;
    /** Changed with others at once (bulk edits, rules, name cleanup). */
    bulk?: boolean;
    /** Recorded as the other side of a transfer. */
    otherSide?: boolean;
    /** The bank removed its copy of a transaction that was yours first: yours stays. */
    kept?: boolean;
  };
}

/** Who made a change: a member, rules, an import, the bank (sync), or Fiscus itself. */
export type TransactionHistoryActor =
  | { kind: 'member'; memberId: string | null; label: string }
  | { kind: 'rule'; rules: { id: string; name: string | null }[]; label: string }
  | { kind: 'import' | 'bank' | 'system'; label: string };

export interface TransactionFieldChange {
  /**
   * A transaction field (`displayName`, `amountMinor`, `date`, `categoryId`, `reviewStatus`,
   * `excluded`, `isBusiness`, `tagIds`, `transferExternal`, `attribution`), or `addTagIds` /
   * `removeTagIds` for tags added or removed, or `transfer` for what a rule's "transfer to" did.
   */
  field: string;
  from?: unknown;
  to?: unknown;
}

/**
 * The other leg of a transfer. Its account is named only when you can see it; otherwise only the
 * people who own it are ("Transfer to Bea", F1).
 */
export interface TransferCounterpart {
  /** The other transaction, when you can see its account. */
  transactionId: string | null;
  account: { id: string; name: string; mask: string | null } | null;
  /** Owners of the other leg's account. */
  ownerIds: string[];
}

/** Link a transaction to the other leg of a transfer (TXN-08). */
export const linkTransferSchema = z.object({ transactionId: z.uuid() });

/** Undoes links made in the review: the transfer groups they made (#332). */
export const unlinkTransferGroupsSchema = z.object({
  groups: z.array(z.uuid()).min(1).max(1000),
});

/** Pairs a person confirmed in the transfer review, linked together (#332). */
export const linkTransferPairsSchema = z.object({
  pairs: z
    .array(z.object({ out: z.uuid(), into: z.uuid() }))
    .min(1)
    .max(500),
});

/** What linking did: the pairs linked, the ones that settled, and any refused. */
export interface LinkTransfersResult {
  linked: number;
  /** Other pairs the links left with only one possible match, so linked too. */
  settled: number;
  /** Every transfer it made, settled ones too: what Undo unlinks. */
  groups: string[];
  refused: {
    /** The pair's money-out leg. */
    id: string;
    code:
      | 'not_found'
      | 'forbidden'
      | 'already_linked'
      | 'not_editable'
      | 'same_account'
      | 'not_opposite';
  }[];
}

/** What waits for you in the review queue (#44, transfers.md §2). */
export interface ReviewCount {
  /** Both together: the badge. */
  count: number;
  /** Needing review, in accounts you can categorize. */
  transactions: number;
  /** Suggested transfer pairs and transfers with no other side, in accounts you own. */
  transfers: number;
  /** Synced transactions that may be ones already here, in accounts you own (#80). */
  duplicates: number;
}

/**
 * A transaction as the transfer review lists it: only what its row shows, so a large import's
 * review stays light (#332). Opening one loads the whole transaction.
 */
export interface TransferReviewTransaction {
  id: string;
  date: string;
  amountMinor: number;
  currency: string;
  displayName: string;
  categoryId: string | null;
  /** The review only lists accounts you own, so the account is always named. */
  account: { id: string; name: string };
  version: number;
}

/** The transfer review (docs/design/transfers.md §2). */
export interface TransferReview {
  /** Money out of one of your accounts, and the money coming into another that may be its other side. */
  suggested: {
    transaction: TransferReviewTransaction;
    candidates: TransferReviewTransaction[];
    /** With one candidate: other transactions that could also be its other side. */
    rivals: TransferReviewTransaction[];
    /** "Link all" links it: one candidate either way, or identical transfers in step. */
    unique: boolean;
    /**
     * Why it wasn't linked automatically: identical transfers in step (round-ups; any pairing is
     * right), several different candidates, one candidate that could also pair with something
     * else (`rivals`), too far apart for automatic linking, or the only match either way (from
     * before automatic linking, or once linking another settled it).
     */
    reason: 'identical' | 'several' | 'rivals' | 'far_apart' | 'one_match';
  }[];
  /** In a transfer category, over a week old, and nothing that could be its other side. */
  unmatched: TransferReviewTransaction[];
  /** The full counts: the lists stop at 1,000 each. */
  counts: { suggested: number; unmatched: number; unique: number };
}

/**
 * A synced transaction held as a possible duplicate (bank connections walkthrough D7, #80): it
 * looks like one already in the account without matching it exactly, so it isn't in the ledger
 * until an owner of the account decides.
 */
export interface PossibleDuplicate {
  id: string;
  /** Accounts you own: always named. */
  account: { id: string; name: string };
  /** The bank's transaction, as it would come in. */
  bank: {
    date: string;
    amountMinor: number;
    currency: string;
    displayName: string;
    /** As the bank had it. Untrusted text. */
    originalDescription: string;
  };
  /**
   * Transactions already here it may be, closest date first. Empty once none still could be
   * (deleted, or another bank transaction matched them): then it can only be added.
   */
  candidates: TransferReviewTransaction[];
  heldAt: string;
}

/** "Same transaction" keeps yours, with the bank's id; "Different" adds the bank's (D7). */
export const decidePossibleDuplicateSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('same'), transactionId: z.uuid() }),
  z.object({ decision: z.literal('different') }),
]);

/** The transaction that has the bank's id now: yours, or the one added. */
export interface PossibleDuplicateDecision {
  transactionId: string;
}

export interface BulkUpdateResult {
  updated: string[];
  refused: {
    id: string;
    code: 'not_found' | 'forbidden' | 'not_editable' | 'different_currency' | 'already_there';
  }[];
}

/** Moves transactions to another account (TXN-12). Splits move with all their parts. */
export const moveTransactionsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
  accountId: z.uuid(),
});

export const cashFlowQuerySchema = z
  .object({ lens: lensSchema.default('all'), ...optionalRangeFields })
  .extend({
    range: optionalRangeFields.range.default('last_6m'),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
  })
  .refine((q) => q.range !== 'custom' || (q.from && q.to), 'A custom range needs "from" and "to"');

export interface CashFlowBucket {
  start: string;
  end: string;
  /** Not over yet, or cut off by the range (ADR 0011 §3). */
  partial: boolean;
  /** Null before the first transaction in view: no data, not zero. */
  incomeMinor: number | null;
  /** Net of refunds, so below zero when more came back than was spent. */
  spendingMinor: number | null;
  /** Moved between own and joint accounts: in under `shared`, out (negative) under one member's
   * lens, 0 under `all` (reports walkthrough R4). */
  contributionsMinor: number | null;
  /** Income, less spending, plus contributions. */
  netMinor: number | null;
}

export interface CashFlowTotals {
  incomeMinor: number;
  spendingMinor: number;
  contributionsMinor: number;
  netMinor: number;
}

/**
 * Income is what's in income categories, and uncategorized deposits; a refund lowers spending,
 * as in budgets (reports walkthrough R3).
 */
export interface CashFlow {
  currency: string;
  range: RangeMeta;
  buckets: CashFlowBucket[];
  totals: CashFlowTotals;
  /** Under `shared`: who contributed over the range, most first (null: not one person). */
  contributors: { memberId: string | null; amountMinor: number }[];
  /** Per bucket, over complete buckets with data only. */
  averages: { [K in keyof CashFlowTotals]: number | null };
  comparison: CashFlowTotals | null;
  /** Transactions left out because they're in another currency (#43). */
  unconverted: { currency: string; transactions: number }[];
}

export const cashFlowBreakdownQuerySchema = cashFlowQuerySchema.and(
  z.object({ by: z.enum(['category', 'merchant']).default('category') }),
);

/** What made up a range's money in and out, most spent first; the rows add up to cash flow's. */
export interface CashFlowBreakdown {
  currency: string;
  from: string;
  to: string;
  rows: {
    /** Null by merchant. Uncategorized is one row, with its own id. */
    categoryId: string | null;
    name: string;
    group: string | null;
    incomeMinor: number;
    /** Net of refunds. */
    spendingMinor: number;
    transactions: number;
  }[];
}

/** The Spending (`out`) and Income (`in`) reports (reports walkthrough §2). */
export const flowReportQuerySchema = cashFlowQuerySchema.and(
  z.object({
    ...transactionFilterFields,
    side: z.enum(['in', 'out']),
    by: z.enum(['category', 'merchant', 'tag', 'person']).default('category'),
  }),
);
export type FlowReportBy = 'category' | 'merchant' | 'tag' | 'person';

/** One side of cash flow over a range. Spending is positive, net of refunds. */
export interface FlowReport {
  currency: string;
  range: RangeMeta;
  buckets: {
    start: string;
    end: string;
    partial: boolean;
    /** Null before the first transaction in view: no data, not zero. */
    amountMinor: number | null;
  }[];
  totals: {
    amountMinor: number;
    /** The comparison's, when there is one. */
    beforeMinor: number | null;
    /** Per period, over whole ones with data. */
    averageMinor: number | null;
    transactions: number;
  };
  rows: {
    /** The category, tag or member id, the merchant's name, or `shared`; null: untagged. */
    key: string | null;
    /** Null for untagged, shared, and a member who's gone. */
    name: string | null;
    /** The category's group; null for Uncategorized. */
    group: string | null;
    amountMinor: number;
    beforeMinor: number | null;
    averageMinor: number | null;
    transactions: number;
    /** What's in each period that has any: its place in `buckets`, and the amount. */
    periods: [number, number][];
  }[];
  /** By tag: counted under each of their tags, so rows come to more than the total (R7). */
  severalTags: { transactions: number; amountMinor: number } | null;
  /** How much of it goals paid for: budgets leave that out, reports don't (R3). */
  fromGoalsMinor: number;
  unconverted: { currency: string; transactions: number }[];
}

/** What a list filtered by `flow` comes to, over every page. */
export interface FlowTotals {
  count: number;
  amountMinor: number;
  currency: string;
}

export const preferenceKeySchema = z
  .string()
  .regex(/^[a-z0-9:_-]{1,64}$/, 'Invalid preference key');
export const setPreferenceSchema = z.object({
  value: z.json().refine((v) => JSON.stringify(v).length <= 2000, 'Preference is too large'),
});

/** #42: a transaction whose name is still the bank's text, and the cleaner name it would get. */
export interface NameCleanup {
  id: string;
  date: string;
  amountMinor: number;
  currency: string;
  from: string;
  to: string;
}

export interface NameCleanupPreview {
  /** How many names would change, of those you can categorize. */
  total: number;
  /** The first of them, newest first. */
  changes: NameCleanup[];
}

/** Puts names back after a cleanup: only those still as the cleanup left them. */
export const undoNameCleanupSchema = z.object({
  changes: z
    .array(z.object({ id: z.uuid(), from: z.string().max(500), to: z.string().max(500) }))
    .max(20_000),
});

/** The fields corrections are about: what a rule can set. */
export const CORRECTED_FIELDS = ['displayName', 'categoryId', 'tagIds'] as const;
export type CorrectedField = (typeof CORRECTED_FIELDS)[number];

/** `GET …/transactions/corrections` (#528). */
export const correctionsQuerySchema = z.object({
  /** Only transactions on or after this day. */
  since: isoDateSchema.optional(),
  cursor: z.string().max(600).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/**
 * A transaction whose name, category or tags a person or a file chose (#528): what the bank said
 * beside what it became, for suggesting rules. Newest first.
 */
export interface TransactionCorrection {
  id: string;
  accountId: string;
  /** The day it counts on. */
  date: string;
  amountMinor: number;
  currency: string;
  /** As the bank or file had it: what a rule matches. Untrusted text (ADR 0009). */
  originalDescription: string;
  displayName: string;
  categoryId: string | null;
  tagIds: string[];
  /**
   * Which of them a person or a file set; the rest are the bank's or a rule's. Applying a rule
   * to existing transactions can change these too, and leaves them marked.
   */
  set: CorrectedField[];
  /** Where it came from: `import` for a file (Monarch's categories), `manual` for typed in. */
  source: 'provider' | 'import' | 'manual';
}
