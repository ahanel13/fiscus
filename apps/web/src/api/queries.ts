// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  ConsentRequest,
  Account,
  AccountLayout,
  Allowance,
  AuthStatus,
  BalancePoint,
  BankConnectionsOverview,
  BudgetMonth,
  BudgetScope,
  BudgetSuggestion,
  BudgetSummary,
  BudgetTemplate,
  GoalContributions,
  GoalsOverview,
  CashFlow,
  CashFlowBreakdown,
  FlowReport,
  FlowTotals,
  CategoryGroup,
  Connection,
  ConnectionSetup,
  Household,
  HouseholdMember,
  OwnershipClaimState,
  HouseholdPlaidKeys,
  ImportBatch,
  ImportProfile,
  IncomeSplit,
  InvitePreview,
  Lens,
  MailStatus,
  Me,
  NetWorth,
  NetWorthReport,
  NotificationList,
  NotificationSettingsView,
  PlaidAvailability,
  PossibleDuplicate,
  RecurringMonth,
  RecurringSeries,
  ReviewCount,
  ServerInvite,
  ServerInvitePreview,
  SessionSummary,
  SimpleFinAvailability,
  SplitPolicies,
  Tag,
  Transaction,
  TransactionHistoryEntry,
  TransactionSort,
  TransferReview,
} from '@fiscus/shared';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from './client.js';

type Data<T> = { data: T };

export const authStatusQuery = queryOptions({
  queryKey: ['auth', 'status'],
  queryFn: async () => (await api<Data<AuthStatus>>('GET', '/api/v1/auth/status')).data,
});

export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async () => (await api<Data<Me>>('GET', '/api/v1/me')).data,
  staleTime: 30_000,
});

export const householdQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id],
    queryFn: async () => (await api<Data<Household>>('GET', `/api/v1/households/${id}`)).data,
  });

export const membersQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'members'],
    queryFn: async () =>
      (await api<Data<HouseholdMember[]>>('GET', `/api/v1/households/${id}/members`)).data,
  });

/** The household's open ownership claim, and whether you could start one (#267, HH-17). */
export const ownershipClaimQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'ownership-claim'],
    queryFn: async () =>
      (
        await api<Data<OwnershipClaimState>>(
          'GET',
          `/api/v1/households/${id}/ownership-claims/current`,
        )
      ).data,
  });

export const sessionsQuery = queryOptions({
  queryKey: ['me', 'sessions'],
  queryFn: async () => (await api<Data<SessionSummary[]>>('GET', '/api/v1/me/sessions')).data,
});

export const lookupInvite = async (token: string) =>
  (await api<Data<InvitePreview>>('POST', '/api/v1/invites/lookup', { body: { token } })).data;

export const lookupServerInvite = async (token: string) =>
  (await api<Data<ServerInvitePreview>>('POST', '/api/v1/auth/join/lookup', { body: { token } }))
    .data;

/** Server invites not yet used (instance admins, ADM-08). */
export const serverInvitesQuery = queryOptions({
  queryKey: ['admin', 'invites'],
  queryFn: async () => (await api<Data<ServerInvite[]>>('GET', '/api/v1/admin/invites')).data,
});

/** Server → Bank connections: Plaid's status and the bank settings (instance admins, #400). */
export const bankConnectionsQuery = queryOptions({
  queryKey: ['admin', 'bank-connections'],
  queryFn: async () =>
    (await api<Data<BankConnectionsOverview>>('GET', '/api/v1/admin/bank-connections')).data,
});

const hh = (id: string) => `/api/v1/households/${id}`;

/** Whether "Connect a bank" can use Plaid in this household (#79); owners and members only. */
export const plaidAvailabilityQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'plaid'],
    queryFn: async () => (await api<Data<PlaidAvailability>>('GET', `${hh(id)}/plaid`)).data,
    staleTime: 60_000,
  });

/** Whether the server's admin has SimpleFIN on (#91). */
export const simpleFinAvailabilityQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'simplefin'],
    queryFn: async () =>
      (await api<Data<SimpleFinAvailability>>('GET', `${hh(id)}/simplefin`)).data,
    staleTime: 60_000,
  });

/**
 * The bank connections behind the accounts you see, and your own (ACC-02, #81). While one is due
 * (just refreshed or signed in again), asked again every few seconds, so its sync shows up.
 */
export const connectionsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'connections'],
    queryFn: async () => (await api<Data<Connection[]>>('GET', `${hh(id)}/connections`)).data,
    refetchInterval: (q) =>
      q.state.data?.some(
        (c) =>
          (c.status === 'ok' || c.status === 'error') &&
          c.nextSyncAt &&
          Date.parse(c.nextSyncAt) <= Date.now(),
      )
        ? 5_000
        : 60_000,
  });

/** The household's own Plaid keys, as far as they're shown, for its owners (#83, HH-08). */
export const plaidKeysQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'plaid-credentials'],
    queryFn: async () =>
      (await api<Data<HouseholdPlaidKeys>>('GET', `${hh(id)}/plaid-credentials`)).data,
  });

/** A connection being set up: what the bank offers, again, after a reload (#79, D4). */
export const connectionSetupQuery = (id: string, connectionId: string) =>
  queryOptions({
    queryKey: ['households', id, 'connections', connectionId, 'setup'],
    queryFn: async () =>
      (await api<Data<ConnectionSetup>>('GET', `${hh(id)}/connections/${connectionId}/setup`)).data,
    retry: false,
    staleTime: Infinity,
  });

/** With range parameters (rangeParams()), each account carries its change over the range (#353). */
/** Your own arrangement of the accounts list: groups and order (#48). */
export const accountLayoutQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'account-layout'],
    queryFn: async () => (await api<Data<AccountLayout>>('GET', `${hh(id)}/account-layout`)).data,
  });

export const accountsQuery = (
  id: string,
  lens: Lens,
  include: 'open' | 'closed' = 'open',
  range?: URLSearchParams,
) =>
  queryOptions({
    queryKey: ['households', id, 'accounts', { lens, include, range: range?.toString() ?? null }],
    queryFn: async () => {
      const params = new URLSearchParams(range);
      params.set('lens', lens);
      params.set('include', include);
      return (await api<Data<Account[]>>('GET', `${hh(id)}/accounts?${params}`)).data;
    },
  });

export const accountQuery = (id: string, accountId: string) =>
  queryOptions({
    queryKey: ['households', id, 'accounts', accountId],
    queryFn: async () => (await api<Data<Account>>('GET', `${hh(id)}/accounts/${accountId}`)).data,
  });

/** An account's balances: the last 365 days, or a range; `opening` leads with the balance in effect. */
export const balancesQuery = (
  id: string,
  accountId: string,
  range?: URLSearchParams,
  opening = false,
) =>
  queryOptions({
    queryKey: [
      'households',
      id,
      'accounts',
      accountId,
      'balances',
      { range: range?.toString() ?? null, opening },
    ],
    queryFn: async () => {
      const params = new URLSearchParams(range);
      if (opening) params.set('opening', 'true');
      return (
        await api<Data<BalancePoint[]>>('GET', `${hh(id)}/accounts/${accountId}/balances?${params}`)
      ).data;
    },
  });

export const netWorthQuery = (id: string, lens: Lens) =>
  queryOptions({
    queryKey: ['households', id, 'net-worth', { lens }],
    queryFn: async () =>
      (await api<Data<NetWorth>>('GET', `${hh(id)}/net-worth?lens=${encodeURIComponent(lens)}`))
        .data,
  });

export const categoriesQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'categories'],
    queryFn: async () => (await api<Data<CategoryGroup[]>>('GET', `${hh(id)}/categories`)).data,
    staleTime: 60_000,
  });

/** The budgets you can see: the household's, and your own (#99). */
/** Goals you see, the accounts you can claim, and any shortfall (goals walkthrough §1). */
export const goalsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'goals'],
    queryFn: async () => (await api<Data<GoalsOverview>>('GET', `${hh(id)}/goals`)).data,
  });

/** Who's put in to a goal (#133, G7, G11): each member's contributions. */
export const goalContributionsQuery = (id: string, goalId: string) =>
  queryOptions({
    queryKey: ['households', id, 'goals', goalId, 'contributions'],
    queryFn: async () =>
      (await api<Data<GoalContributions>>('GET', `${hh(id)}/goals/${goalId}/contributions`)).data,
  });

export const budgetsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'budgets'],
    queryFn: async () => (await api<Data<BudgetSummary[]>>('GET', `${hh(id)}/budgets`)).data,
  });

/** What to start a budget from (D5). */
export const budgetSuggestionQuery = (id: string, scope?: BudgetScope) =>
  queryOptions({
    queryKey: ['households', id, 'budgets', 'suggestion', scope ?? 'default'],
    queryFn: async () =>
      (
        await api<Data<BudgetSuggestion>>(
          'GET',
          `${hh(id)}/budgets/suggestion${scope ? `?scope=${scope}` : ''}`,
        )
      ).data,
  });

/** The household's allowances (#114, D15): amounts only. */
export const allowancesQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'allowances'],
    queryFn: async () => (await api<Data<Allowance[]>>('GET', `${hh(id)}/allowances`)).data,
  });

/** A month of a budget, computed when read (D13). */
export const budgetMonthQuery = (id: string, budgetId: string, month: string) =>
  queryOptions({
    queryKey: ['households', id, 'budgets', budgetId, month],
    queryFn: async () =>
      (await api<Data<BudgetMonth>>('GET', `${hh(id)}/budgets/${budgetId}/months/${month}`)).data,
  });

/** A budget's templates (#105), seen as the budget is. */
export const budgetTemplatesQuery = (id: string, budgetId: string) =>
  queryOptions({
    queryKey: ['households', id, 'budgets', budgetId, 'templates'],
    queryFn: async () =>
      (await api<Data<BudgetTemplate[]>>('GET', `${hh(id)}/budgets/${budgetId}/templates`)).data,
  });

/** Recurring series on the accounts you can see, with their payments and next date (#118). */
export const recurringQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'recurring'],
    queryFn: async () => (await api<Data<RecurringSeries[]>>('GET', `${hh(id)}/recurring`)).data,
  });

/** The household's split rules for shared costs (#109). */
/** A month of what's due, paid and late. */
export const recurringMonthQuery = (id: string, month: string) =>
  queryOptions({
    queryKey: ['households', id, 'recurring', 'month', month],
    queryFn: async () =>
      (await api<Data<RecurringMonth>>('GET', `${hh(id)}/recurring/month?month=${month}`)).data,
  });

export const splitRulesQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'split-rules'],
    queryFn: async () => (await api<Data<SplitPolicies>>('GET', `${hh(id)}/split-rules`)).data,
  });

/** Where a split by income stands: who has agreed, and the split (#110). */
export const incomeSplitQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'income-split'],
    queryFn: async () => (await api<Data<IncomeSplit>>('GET', `${hh(id)}/income-split`)).data,
  });

/** Consent requests (#265, D34): open ones, and those that ended in the last 30 days. */
export const consentRequestsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'consent-requests'],
    queryFn: async () =>
      (await api<Data<ConsentRequest[]>>('GET', `${hh(id)}/consent-requests`)).data,
  });

export const tagsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'tags'],
    queryFn: async () => (await api<Data<Tag[]>>('GET', `${hh(id)}/tags`)).data,
    staleTime: 60_000,
  });

export interface TransactionFilters {
  lens: Lens;
  /** Range parameters (ADR 0011), from rangeParams(). */
  range?: string;
  accounts?: string[];
  categories?: string[];
  /** Any of these. */
  tags?: string[];
  untagged?: boolean;
  /** Exactly this name. */
  merchant?: string;
  q?: string;
  review?: 'needs_review' | 'reviewed';
  /** Only what cash flow counts: money in, out, or both. */
  flow?: 'in' | 'out' | 'any';
  /** Only accounts you review (#45). */
  reviewer?: 'me';
  /** Newest first unless `oldest` (the review queue). */
  order?: 'newest' | 'oldest';
  /** The table's sort (#351); `direction` overrides `order`. */
  sort?: TransactionSort;
  direction?: 'asc' | 'desc';
}

/** The filters as the api takes them, without paging. */
export function transactionParams(filters: TransactionFilters): URLSearchParams {
  const params = new URLSearchParams(filters.range ?? '');
  params.set('lens', filters.lens);
  if (filters.accounts?.length) params.set('accounts', filters.accounts.join(','));
  if (filters.categories?.length) params.set('categories', filters.categories.join(','));
  if (filters.tags?.length) params.set('tags', filters.tags.join(','));
  if (filters.untagged) params.set('untagged', 'true');
  if (filters.merchant !== undefined) params.set('merchant', filters.merchant);
  if (filters.q) params.set('q', filters.q);
  if (filters.review) params.set('review', filters.review);
  if (filters.flow) params.set('flow', filters.flow);
  if (filters.reviewer) params.set('reviewer', filters.reviewer);
  if (filters.order) params.set('order', filters.order);
  if (filters.sort) params.set('sort', filters.sort);
  if (filters.direction) params.set('direction', filters.direction);
  return params;
}

/** Pages of transactions, newest first unless sorted otherwise, by cursor. */
export const transactionsQuery = (id: string, filters: TransactionFilters) =>
  infiniteQueryOptions({
    queryKey: ['households', id, 'transactions', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const params = transactionParams(filters);
      params.set('limit', '50');
      if (pageParam) params.set('cursor', pageParam);
      return api<{ data: Transaction[]; meta: { nextCursor: string | null; totals?: FlowTotals } }>(
        'GET',
        `${hh(id)}/transactions?${params}`,
      );
    },
    getNextPageParam: (last) => last.meta.nextCursor ?? undefined,
  });

/** What waits for you in the review queue (#44): the badge on Transactions. */
export const reviewCountQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'transactions', 'review-count'],
    queryFn: async () =>
      (await api<Data<ReviewCount>>('GET', `${hh(id)}/transactions/review-count`)).data,
    staleTime: 30_000,
  });

/** Synced transactions that may be ones already here, in accounts you own (#80, D7). */
export const possibleDuplicatesQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'transactions', 'possible-duplicates'],
    queryFn: async () =>
      (await api<Data<PossibleDuplicate[]>>('GET', `${hh(id)}/transactions/possible-duplicates`))
        .data,
  });

/** Suggested transfer pairs, and transfers with no other side (transfers.md §2). */
export const transferReviewQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'transactions', 'transfer-review'],
    queryFn: async () =>
      (await api<Data<TransferReview>>('GET', `${hh(id)}/transactions/transfer-review`)).data,
  });

export const transactionQuery = (id: string, transactionId: string) =>
  queryOptions({
    queryKey: ['households', id, 'transactions', 'one', transactionId],
    queryFn: async () =>
      (await api<Data<Transaction>>('GET', `${hh(id)}/transactions/${transactionId}`)).data,
  });

/** A transaction's history, newest first (TXN-11). Refreshed with the ledger after each change. */
export const transactionHistoryQuery = (id: string, transactionId: string) =>
  queryOptions({
    queryKey: ['households', id, 'transactions', 'history', transactionId],
    queryFn: async () =>
      (
        await api<Data<TransactionHistoryEntry[]>>(
          'GET',
          `${hh(id)}/transactions/${transactionId}/history`,
        )
      ).data,
  });

export const preferencesQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'preferences'],
    queryFn: async () =>
      (await api<Data<Record<string, unknown>>>('GET', `${hh(id)}/preferences`)).data,
    staleTime: 5 * 60_000,
  });

export const cashFlowQuery = (id: string, lens: Lens, params: URLSearchParams) =>
  queryOptions({
    queryKey: ['households', id, 'cash-flow', { lens, params: params.toString() }],
    queryFn: async () =>
      (
        await api<Data<CashFlow>>(
          'GET',
          `${hh(id)}/cash-flow?lens=${encodeURIComponent(lens)}&${params}`,
        )
      ).data,
  });

/** The Spending and Income reports; `params` has the range, side, breakdown and filters. */
export const flowReportQuery = (id: string, lens: Lens, params: URLSearchParams) =>
  queryOptions({
    queryKey: [
      'households',
      id,
      'cash-flow',
      'report',
      { lens, params: params.toString() },
    ] as const,
    queryFn: async () =>
      (
        await api<Data<FlowReport>>(
          'GET',
          `${hh(id)}/cash-flow/report?lens=${encodeURIComponent(lens)}&${params}`,
        )
      ).data,
  });

/** What made up a period's money in and out, by category. */
export const cashFlowBreakdownQuery = (id: string, lens: Lens, from: string, to: string) =>
  queryOptions({
    queryKey: ['households', id, 'cash-flow', 'breakdown', { lens, from, to }],
    queryFn: async () =>
      (
        await api<Data<CashFlowBreakdown>>(
          'GET',
          `${hh(id)}/cash-flow/breakdown?${new URLSearchParams({ lens, range: 'custom', from, to })}`,
        )
      ).data,
  });

/** Net worth period by period, account by account. */
export const netWorthReportQuery = (id: string, lens: Lens, params: URLSearchParams) =>
  queryOptions({
    queryKey: ['households', id, 'net-worth', 'report', { lens, params: params.toString() }],
    queryFn: async () =>
      (
        await api<Data<NetWorthReport>>(
          'GET',
          `${hh(id)}/net-worth/report?lens=${encodeURIComponent(lens)}&${params}`,
        )
      ).data,
  });

export const netWorthRangeQuery = (id: string, lens: Lens, params: URLSearchParams) =>
  queryOptions({
    queryKey: ['households', id, 'net-worth', { lens, params: params.toString() }],
    queryFn: async () =>
      (
        await api<Data<NetWorth>>(
          'GET',
          `${hh(id)}/net-worth?lens=${encodeURIComponent(lens)}&${params}`,
        )
      ).data,
  });

export const importProfilesQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'import-profiles'],
    queryFn: async () =>
      (await api<Data<ImportProfile[]>>('GET', `${hh(id)}/import-profiles`)).data,
  });

export const importsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'imports'],
    queryFn: async () => (await api<Data<ImportBatch[]>>('GET', `${hh(id)}/imports`)).data,
  });

/** How earlier imports mapped category names (lower-cased name → category id). */
export const importCategoryMapQuery = (id: string, format: 'csv' | 'monarch') =>
  queryOptions({
    queryKey: ['households', id, 'imports', 'category-map', format],
    queryFn: async () =>
      (
        await api<Data<Record<string, string>>>(
          'GET',
          `${hh(id)}/imports/category-map?format=${format}`,
        )
      ).data,
  });

/** The bell (#130): your recent notifications and the unread count, checked every minute. */
export const notificationsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'notifications'],
    queryFn: async () => (await api<Data<NotificationList>>('GET', `${hh(id)}/notifications`)).data,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

/** Settings → Notifications: your channels and rules (bills walkthrough §7). */
export const notificationSettingsQuery = (id: string) =>
  queryOptions({
    queryKey: ['households', id, 'notifications', 'settings'],
    queryFn: async () =>
      (await api<Data<NotificationSettingsView>>('GET', `${hh(id)}/notifications/settings`)).data,
  });

/** Server → Email (D16): whether the server can send it. */
export const mailStatusQuery = queryOptions({
  queryKey: ['admin', 'mail'],
  queryFn: async () => (await api<Data<MailStatus>>('GET', '/api/v1/admin/mail')).data,
});
