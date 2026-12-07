// SPDX-License-Identifier: AGPL-3.0-or-later
import { categories, categoryGroups, type Executor, transactions } from '@fiscus/db';
import type { AccessLevel } from '@fiscus/shared';
import { and, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { notOnHistoryCopy } from './access.js';
import type { HouseholdActivity } from './activity.js';

// Transfers between your own accounts (#40, docs/design/imports.md §5). Two transactions linked by
// `transfer_group_id`, both in a transfer category, so cash flow leaves them out. Linking needs
// ownership of both legs (TXN-08); unlinking puts each leg's previous category back.

type Row = typeof transactions.$inferSelect;

/**
 * How far apart two legs may be for detection to link them: business days, since a Friday ACH
 * between banks can land the next Wednesday (docs/design/transfers.md §1). Holidays aren't known.
 */
export const TRANSFER_WINDOW_BUSINESS_DAYS = 3;
/** How far apart a suggested pair may be, in calendar days (the review, linking by hand). */
export const SUGGEST_WINDOW_DAYS = 10;
/** A transfer with no other side is asked about once it's this old: younger may be in transit. */
export const UNMATCHED_AFTER_DAYS = 7;

export interface TransferCategories {
  /** The system Transfer category: what a linked leg gets unless it's in a transfer kind already. */
  transfer: string;
  uncategorized: string | null;
  /** Categories in groups of kind `transfer` (Transfer, Credit Card Payment, …). */
  transferKind: Set<string>;
  /** The transfer categories that can be one side of a pair: not the one-sided ones (Buy, Sell). */
  pairable: Set<string>;
}

export async function transferCategories(tx: Executor): Promise<TransferCategories> {
  const rows = await tx
    .select({
      id: categories.id,
      systemKey: categories.systemKey,
      oneSided: categories.oneSided,
      kind: categoryGroups.kind,
    })
    .from(categories)
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId));
  return {
    transfer: rows.find((r) => r.systemKey === 'transfer')!.id,
    uncategorized: rows.find((r) => r.systemKey === 'uncategorized')?.id ?? null,
    transferKind: new Set(rows.filter((r) => r.kind === 'transfer').map((r) => r.id)),
    pairable: new Set(rows.filter((r) => r.kind === 'transfer' && !r.oneSided).map((r) => r.id)),
  };
}

/**
 * Whether a transaction can be one leg of a transfer at all. Detection also needs it to be
 * uncategorized or in a transfer category: a purchase someone filed under Groceries is not a
 * transfer just because a refund of the same amount landed elsewhere.
 */
export const linkable = (r: Row) =>
  !r.deletedAt && !r.hasSplits && !r.parentId && !r.pending && !r.transferGroupId;

const detectable = (r: Row, cats: TransferCategories) =>
  linkable(r) &&
  !r.transferExternal &&
  (r.categoryId === null || r.categoryId === cats.uncategorized || cats.pairable.has(r.categoryId));

/** One side of a possible transfer: a transaction, or a file row not imported yet (preview). */
export type Leg = Pick<Row, 'id' | 'accountId' | 'amountMinor' | 'currency' | 'effectiveDate'>;

const DAY_MS = 86_400_000;
const shiftDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

/** Weekdays after the earlier date up to and including the later one: Friday → Wednesday is 3. */
export function businessDaysApart(a: string, b: string): number {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const total = daysApart(from, to);
  if (total > 31) return total; // far apart either way; don't walk the calendar
  let count = 0;
  for (let d = 1; d <= total; d++) {
    const day = new Date(Date.parse(from) + d * DAY_MS).getUTCDay();
    if (day !== 0 && day !== 6) count++;
  }
  return count;
}

/** How close two legs' dates must be, and how many calendar days that can span at most. */
interface Window {
  calendarDays: number;
  within: (a: string, b: string) => boolean;
}
const DETECT: Window = {
  // 3 business days span at most 5 calendar days (Friday → Wednesday).
  calendarDays: TRANSFER_WINDOW_BUSINESS_DAYS + 2,
  within: (a, b) => businessDaysApart(a, b) <= TRANSFER_WINDOW_BUSINESS_DAYS,
};
const SUGGEST: Window = {
  calendarDays: SUGGEST_WINDOW_DAYS,
  within: (a, b) => daysApart(a, b) <= SUGGEST_WINDOW_DAYS,
};

/** The opposite amount, the same currency, another account, within the window. */
const legsMatch = (a: Leg, b: Leg, window: Window) =>
  a.id !== b.id &&
  a.amountMinor === -b.amountMinor &&
  a.currency === b.currency &&
  a.accountId !== b.accountId &&
  window.within(a.effectiveDate, b.effectiveDate);

/** Pairs of legs matching each other, from two lists, grouped by amount to stay linear. */
function pairsBetween(from: Leg[], to: Leg[], window: Window = DETECT): [string, string][] {
  const byAmount = Map.groupBy(to, (o) => o.amountMinor);
  return from.flatMap((n) =>
    (byAmount.get(-n.amountMinor) ?? [])
      .filter((o) => legsMatch(n, o, window))
      .map((o): [string, string] => [n.id, o.id]),
  );
}

/**
 * Transactions the caller can see that could be the other leg of any of `legs`: the opposite
 * amount within the window, not linked, uncategorized or a transfer. One query by amount, paired
 * in code: a self-join in SQL grows with the whole ledger.
 */
async function ledgerCandidates(
  tx: Executor,
  legs: Leg[],
  cats: TransferCategories,
  window: Window = DETECT,
): Promise<Leg[]> {
  if (legs.length === 0) return [];
  const eligible = [...cats.pairable, ...(cats.uncategorized ? [cats.uncategorized] : [])];
  const dates = legs.map((l) => l.effectiveDate).sort();
  return tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      effectiveDate: transactions.effectiveDate,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.amountMinor, [...new Set(legs.map((l) => -l.amountMinor))]),
        gte(transactions.effectiveDate, shiftDays(dates[0]!, -window.calendarDays)),
        lte(transactions.effectiveDate, shiftDays(dates.at(-1)!, window.calendarDays)),
        isNull(transactions.transferGroupId),
        eq(transactions.transferExternal, false),
        isNull(transactions.deletedAt),
        isNull(transactions.parentId),
        eq(transactions.hasSplits, false),
        eq(transactions.pending, false),
        or(isNull(transactions.categoryId), inArray(transactions.categoryId, eligible)),
        notOnHistoryCopy(transactions.accountId),
      ),
    );
}

/**
 * Pairs for groups of interchangeable transfers: where the possible matches form a block with
 * exactly one kind of transaction on each side (same account, amount, and day), as many on one
 * side as the other, each matching every one opposite. Two $0.75 round-ups out of checking and two
 * into a savings vault the same day: any pairing is the right one, so they're paired in order.
 * Anything less clean (three and two, or a block with a different day in it) is left for a person.
 */
export function interchangeablePairs(
  edges: Map<string, Set<string>>,
  byId: Map<string, Leg>,
  skip: Set<string>,
): [Leg, Leg][][] {
  const kind = (l: Leg) => `${l.accountId}|${l.currency}|${l.amountMinor}|${l.effectiveDate}`;
  const seen = new Set<string>();
  const out: [Leg, Leg][][] = [];
  for (const start of edges.keys()) {
    if (seen.has(start)) continue;
    const block: string[] = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.pop()!;
      block.push(id);
      for (const next of edges.get(id) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    if (block.length < 4 || block.some((id) => skip.has(id) || !byId.has(id))) continue;
    const kinds = Map.groupBy(
      block.map((id) => byId.get(id)!),
      kind,
    );
    if (kinds.size !== 2) continue;
    const [a, b] = [...kinds.values()] as [Leg[], Leg[]];
    if (a.length !== b.length) continue;
    // Each matches every one opposite, and nothing else.
    const complete = (side: Leg[], other: Leg[]) =>
      side.every((l) => edges.get(l.id)?.size === other.length);
    if (!complete(a, b) || !complete(b, a)) continue;
    const byIdOrder = (x: Leg, y: Leg) => x.id.localeCompare(y.id);
    const [outs, ins] = a[0]!.amountMinor < 0 ? [a, b] : [b, a];
    outs.sort(byIdOrder);
    ins.sort(byIdOrder);
    out.push(outs.map((o, i): [Leg, Leg] => [o, ins[i]!]));
  }
  return out;
}

/**
 * The unambiguous transfers for `legs` (already eligible: unlinked, uncategorized or a transfer):
 * each side has exactly one possible other side, among `legs` and the ledger, and the caller owns
 * both accounts (TXN-08). `legs` may be transactions or, for a preview, file rows not stored yet.
 * Returns the pairs, each with a leg from `legs` first, and the ledger legs involved. `sees`
 * narrows the ledger to the accounts the person it runs for can see, for system context, which
 * sees them all (sync, #80); otherwise row-level security already has.
 */
export async function findTransfers(
  tx: Executor,
  legs: Leg[],
  cats: TransferCategories,
  owns: (accountId: string) => boolean,
  sees: (accountId: string) => boolean = () => true,
): Promise<{ pairs: [Leg, Leg][]; ledger: Leg[] }> {
  const mine = new Set(legs.map((l) => l.id));
  const visibleCandidates = async (of: Leg[]) =>
    (await ledgerCandidates(tx, of, cats)).filter((o) => sees(o.accountId));
  const fromLedger = (await visibleCandidates(legs)).filter((o) => !mine.has(o.id));
  const first = [...pairsBetween(legs, legs), ...pairsBetween(legs, fromLedger)];
  if (first.length === 0) return { pairs: [], ledger: [] };
  // Every possible leg of every ledger leg involved, so "exactly one" holds from both sides.
  const paired = new Set(first.map(([, b]) => b));
  const ledger = fromLedger.filter((o) => paired.has(o.id));
  const further = await visibleCandidates(ledger);
  const second = pairsBetween(ledger, further);
  const candidates = new Map<string, Set<string>>();
  const add = (a: string, b: string) => candidates.set(a, (candidates.get(a) ?? new Set()).add(b));
  for (const [a, b] of [...first, ...second]) {
    add(a, b);
    add(b, a);
  }
  const byId = new Map<string, Leg>([...further, ...ledger, ...legs].map((l) => [l.id, l]));
  const pairs: [Leg, Leg][] = [];
  const taken = new Set<string>();
  for (const a of legs) {
    const options = candidates.get(a.id);
    if (options?.size !== 1) continue;
    const b = byId.get([...options][0]!);
    if (!b || candidates.get(b.id)?.size !== 1 || taken.has(a.id) || taken.has(b.id)) continue;
    if (!owns(a.accountId) || !owns(b.accountId)) continue;
    taken.add(a.id).add(b.id);
    pairs.push([a, b]);
  }
  // Identical transfers in step (round-ups): any pairing is right.
  for (const block of interchangeablePairs(candidates, byId, taken)) {
    // Only blocks with something arriving now: older ones are the review's to suggest.
    if (!block.some(([a, b]) => mine.has(a.id) || mine.has(b.id))) continue;
    if (!block.every(([a, b]) => owns(a.accountId) && owns(b.accountId))) continue;
    for (const [a, b] of block) {
      taken.add(a.id).add(b.id);
      pairs.push(mine.has(a.id) || !mine.has(b.id) ? [a, b] : [b, a]);
    }
  }
  return { pairs, ledger };
}

/**
 * Links the transfers among `ids` that are unambiguous (findTransfers). Anything else is left as
 * it is. Runs on import, on manual entry, and on sync. Returns the transfer groups it made, one
 * per pair. With `onlyVisible` (system context: sync, for its connection's owner), the ledger is
 * narrowed to the accounts in `levels`, as row-level security would narrow it for that member.
 */
export async function detectTransfers(
  tx: Executor,
  activity: HouseholdActivity,
  ids: string[],
  levels: Map<string, AccessLevel>,
  onlyVisible = false,
): Promise<string[]> {
  if (ids.length === 0) return [];
  const cats = await transferCategories(tx);
  const owns = (accountId: string) => levels.get(accountId) === 'owner';
  const arrived = (
    await tx
      .select()
      .from(transactions)
      .where(and(inArray(transactions.id, ids), isNull(transactions.deletedAt)))
  ).filter((r) => linkable(r) && !r.transferExternal);
  // First, transfers a rule is waiting for (transfers.md §3): whatever lands in that account, in
  // any category, within the rule's days.
  const awaited = await awaitedTransfers(tx, arrived, owns);
  const done = new Set(awaited.flatMap(([a, b]) => [a.id, b.id]));
  const rows = arrived.filter((r) => !done.has(r.id) && detectable(r, cats));
  const { pairs } = await findTransfers(
    tx,
    rows,
    cats,
    owns,
    onlyVisible ? (accountId) => levels.has(accountId) : undefined,
  );
  return linkTransfers(tx, activity, [...awaited, ...pairs], cats, true);
}

/**
 * After a person links a transfer: what it settles. A deposit that could have come from either of
 * two accounts has only one left once the other is linked, so detection links that pair too, as it
 * would have if the choice had never been there. Returns the transfer groups it made.
 */
export async function detectAround(
  tx: Executor,
  activity: HouseholdActivity,
  linked: Leg[],
  levels: Map<string, AccessLevel>,
): Promise<string[]> {
  const neighbours = await ledgerCandidates(tx, linked, await transferCategories(tx));
  return detectTransfers(
    tx,
    activity,
    neighbours.map((l) => l.id),
    levels,
  );
}

/**
 * Pairs of (a transaction a rule is waiting on, one of `arrived` in the account it waits for):
 * the opposite amount, within the rule's days, the nearest first; both accounts yours.
 */
async function awaitedTransfers(
  tx: Executor,
  arrived: Row[],
  owns: (accountId: string) => boolean,
): Promise<[Leg, Leg][]> {
  if (arrived.length === 0) return [];
  const waiting = await tx
    .select()
    .from(transactions)
    .where(
      and(
        inArray(transactions.transferExpectedAccountId, [
          ...new Set(arrived.map((r) => r.accountId)),
        ]),
        inArray(transactions.amountMinor, [...new Set(arrived.map((r) => -r.amountMinor))]),
        isNull(transactions.transferGroupId),
        isNull(transactions.deletedAt),
      ),
    );
  const pairs: [Leg, Leg][] = [];
  const taken = new Set<string>();
  for (const w of waiting.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))) {
    const match = arrived
      .filter(
        (r) =>
          !taken.has(r.id) &&
          r.accountId === w.transferExpectedAccountId &&
          r.amountMinor === -w.amountMinor &&
          r.currency === w.currency &&
          daysApart(r.effectiveDate, w.effectiveDate) <= (w.transferExpectedDays ?? 0),
      )
      .sort(
        (x, y) =>
          daysApart(x.effectiveDate, w.effectiveDate) - daysApart(y.effectiveDate, w.effectiveDate),
      )[0];
    if (!match || !owns(w.accountId) || !owns(match.accountId)) continue;
    taken.add(match.id);
    pairs.push([w, match]);
  }
  return pairs;
}

/** What the transfer review shows (docs/design/transfers.md §2), as transaction ids. */
export interface TransferReviewIds {
  /** Money-out leg → its possible other sides, newest first. */
  suggested: Map<string, string[]>;
  /** Pairs "Link all" links: one candidate either way, or identical transfers in step. */
  unique: [Leg, Leg][];
  /** Money-out legs whose candidates are identical transfers in step (round-ups). */
  identical: Set<string>;
  /**
   * Money-out legs with one candidate that could also be the other side of something else: those
   * other transactions, so the review can say which.
   */
  rivals: Map<string, string[]>;
  /** Transfers older than UNMATCHED_AFTER_DAYS with no possible other side, newest first. */
  unmatched: string[];
}

/**
 * The transfer review for accounts in `owned`: unlinked transfer-category rows and their possible
 * other sides within SUGGEST_WINDOW_DAYS (uncategorized or a transfer, in another owned account),
 * and the ones with none at all. Worked out on request; it reads only.
 */
export async function transferReview(
  tx: Executor,
  cats: TransferCategories,
  owned: Set<string>,
  today: string,
): Promise<TransferReviewIds> {
  const empty: TransferReviewIds = {
    suggested: new Map(),
    unique: [],
    identical: new Set(),
    rivals: new Map(),
    unmatched: [],
  };
  if (owned.size === 0 || cats.pairable.size === 0) return empty;
  const sources = await tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      effectiveDate: transactions.effectiveDate,
      expectedDays: transactions.transferExpectedDays,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.accountId, [...owned]),
        inArray(transactions.categoryId, [...cats.pairable]),
        isNull(transactions.transferGroupId),
        eq(transactions.transferExternal, false),
        isNull(transactions.deletedAt),
        isNull(transactions.parentId),
        eq(transactions.hasSplits, false),
        eq(transactions.pending, false),
      ),
    );
  if (sources.length === 0) return empty;
  const mine = (legs: Leg[]) => legs.filter((l) => owned.has(l.accountId));
  const candidates = mine(await ledgerCandidates(tx, sources, cats, SUGGEST));
  const first = pairsBetween(sources, candidates, SUGGEST);
  const byId = new Map<string, Leg>(sources.map((l) => [l.id, l]));
  const others = candidates.filter((o) => !byId.has(o.id));
  for (const o of others) byId.set(o.id, o);
  // Every possible side of every candidate, so "exactly one" holds from both sides.
  const paired = others.filter((o) => first.some(([, b]) => b === o.id));
  const second = pairsBetween(
    paired,
    mine(await ledgerCandidates(tx, paired, cats, SUGGEST)),
    SUGGEST,
  );
  const edges = new Map<string, Set<string>>();
  const add = (a: string, b: string) => edges.set(a, (edges.get(a) ?? new Set()).add(b));
  for (const [a, b] of [...first, ...second]) {
    add(a, b);
    add(b, a);
  }

  const newest = (a: Leg, b: Leg) =>
    b.effectiveDate.localeCompare(a.effectiveDate) || b.id.localeCompare(a.id);
  const suggested = new Map<string, string[]>();
  const unique: [Leg, Leg][] = [];
  const seen = new Set<string>();
  for (const [a, b] of first) {
    const [out, into] = byId.get(a)!.amountMinor < 0 ? [a, b] : [b, a];
    if (seen.has(`${out}|${into}`)) continue;
    seen.add(`${out}|${into}`);
    suggested.set(out, [...(suggested.get(out) ?? []), into]);
  }
  for (const [out, intos] of suggested) {
    if (intos.length === 1 && edges.get(out)?.size === 1 && edges.get(intos[0]!)?.size === 1) {
      unique.push([byId.get(out)!, byId.get(intos[0]!)!]);
    }
  }
  // Identical transfers in step (round-ups): any pairing is right, so "Link all" takes them too.
  const done = new Set(unique.flat().map((l) => l.id));
  const identical = new Set<string>();
  for (const pair of interchangeablePairs(edges, byId, done).flat()) {
    if (!suggested.has(pair[0].id)) continue;
    unique.push(pair);
    identical.add(pair[0].id);
  }
  const rivals = new Map<string, string[]>();
  for (const [out, intos] of suggested) {
    if (intos.length !== 1 || identical.has(out)) continue;
    const others = [...(edges.get(intos[0]!) ?? [])].filter((id) => id !== out);
    if (others.length) rivals.set(out, others);
  }
  const cutoff = shiftDays(today, -UNMATCHED_AFTER_DAYS);
  // A rule waiting for the other side gives it the rule's days, if that's longer.
  const unmatched = sources
    .filter(
      (s) =>
        !edges.has(s.id) &&
        s.effectiveDate <= cutoff &&
        shiftDays(s.effectiveDate, s.expectedDays ?? 0) < today,
    )
    .sort(newest)
    .map((s) => s.id);
  const ordered = new Map(
    [...suggested]
      .sort(([a], [b]) => newest(byId.get(a)!, byId.get(b)!))
      .map(([out, intos]) => [
        out,
        intos.sort(
          (x, y) =>
            daysApart(byId.get(out)!.effectiveDate, byId.get(x)!.effectiveDate) -
            daysApart(byId.get(out)!.effectiveDate, byId.get(y)!.effectiveDate),
        ),
      ]),
  );
  return { suggested: ordered, unique, identical, rivals, unmatched };
}

/**
 * Links pairs of transactions as transfers. Each leg remembers its category and moves to Transfer,
 * unless it's in a transfer category already (Credit Card Payment stays Credit Card Payment).
 * Returns the new transfer groups, one per pair, so a person can undo what they linked (#332).
 */
export async function linkTransfers(
  tx: Executor,
  activity: HouseholdActivity,
  pairs: [Pick<Row, 'id' | 'accountId'>, Pick<Row, 'id' | 'accountId'>][],
  cats: TransferCategories,
  automatic: boolean,
): Promise<string[]> {
  if (pairs.length === 0) return [];
  const groups = pairs.map(() => uuidv7());
  const legs = pairs.flatMap(([a, b], i) => [
    { row: a, group: groups[i]! },
    { row: b, group: groups[i]! },
  ]);
  for (let i = 0; i < legs.length; i += 2000) {
    const part = legs.slice(i, i + 2000);
    await tx.execute(sql`
      UPDATE transactions t
      SET transfer_group_id = v.g,
          transfer_previous_category_id = t.category_id,
          category_id = CASE WHEN t.category_id = ANY(${sql.param([...cats.transferKind])}::uuid[])
                             THEN t.category_id ELSE ${cats.transfer}::uuid END,
          transfer_external = false,
          transfer_expected_account_id = NULL,
          transfer_expected_days = NULL,
          version = t.version + 1
      FROM unnest(${sql.param(part.map((l) => l.row.id))}::uuid[],
                  ${sql.param(part.map((l) => l.group))}::uuid[]) AS v(id, g)
      WHERE t.id = v.id`);
  }
  await recordByAccount(
    activity,
    'transaction.transfer_linked',
    legs.map((l) => l.row),
    { automatic },
  );
  return groups;
}

/**
 * Unlinks the transfers in `groups`: every live leg leaves the group, and a leg still in the
 * Transfer category goes back to the category it had (Uncategorized if that's gone). A leg someone
 * recategorized since keeps their choice. Used when a person unlinks, and when one leg is
 * deleted, undone with its import, moved into the other leg's account, or changed by its bank to
 * another amount (sync, #80).
 */
export async function unlinkTransfers(
  tx: Executor,
  activity: HouseholdActivity,
  groups: string[],
  cause: 'unlinked' | 'deleted' | 'reverted' | 'moved' | 'bank_changed',
): Promise<void> {
  if (groups.length === 0) return;
  const cats = await transferCategories(tx);
  const { rows } = await tx.execute<{ id: string; account_id: string }>(sql`
    UPDATE transactions t
    SET category_id = CASE
          WHEN t.category_id IS DISTINCT FROM ${cats.transfer}::uuid THEN t.category_id
          WHEN EXISTS (SELECT 1 FROM categories c WHERE c.id = t.transfer_previous_category_id
                       AND c.archived_at IS NULL) THEN t.transfer_previous_category_id
          ELSE NULL END,
        transfer_group_id = NULL,
        transfer_previous_category_id = NULL,
        version = t.version + 1
    WHERE t.transfer_group_id = ANY(${sql.param(groups)}::uuid[]) AND t.deleted_at IS NULL
    RETURNING t.id, t.account_id`);
  await recordByAccount(
    activity,
    'transaction.transfer_unlinked',
    rows.map((r) => ({ id: r.id, accountId: r.account_id })),
    { cause },
  );
}

/** One event per account, so each is visible only to members who can see that account. */
async function recordByAccount(
  activity: HouseholdActivity,
  action: string,
  legs: { id: string; accountId: string }[],
  metadata: Record<string, unknown>,
) {
  for (const [accountId, list] of Map.groupBy(legs, (l) => l.accountId)) {
    await activity.record({
      action,
      targetType: 'account',
      targetId: accountId,
      accountId,
      metadata: { ...metadata, count: list.length },
      transactionIds: list.map((l) => l.id),
      changes: { after: { ids: list.map((l) => l.id) } },
    });
  }
}
