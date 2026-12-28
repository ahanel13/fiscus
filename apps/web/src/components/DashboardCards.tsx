// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  addDays,
  type BudgetSummary,
  type Household,
  type HouseholdMember,
  type RecurringOccurrence,
} from '@fiscus/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import {
  budgetMonthQuery,
  budgetsQuery,
  categoriesQuery,
  goalsQuery,
  recurringMonthQuery,
  reviewCountQuery,
  transactionsQuery,
} from '../api/queries.js';
import { thisBudgetMonth } from '../lib/budget-months.js';
import { budgetGlance } from '../lib/budget-summary.js';
import type { Lens } from '../lib/lens.js';
import { forLabel } from '../lib/transactions.js';
import { Amount } from './Amount.js';
import { STATUS } from './GoalRow.js';
import { MerchantLogo } from './MerchantLogo.js';
import { Alert, Badge, ButtonLink, Card, DateText, Skeleton, useToday } from './ui.js';

// The dashboard's cards beside net worth and cash flow (#154, reports walkthrough §1). Each is a
// glance at a page, says the period it's for (R1), and shows only when the household uses it.

function GlanceCard({
  title,
  note,
  to,
  more,
  children,
}: {
  title: string;
  /** The period, and whose. */
  note: ReactNode;
  to: string;
  /** Where the link goes: "Budget". */
  more: string;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="font-semibold">{title}</h2>
        <span className="mr-auto text-sm text-muted">{note}</span>
        <Link
          to={to}
          className="inline-flex min-h-6 items-center text-sm font-medium text-accent-text underline"
        >
          {more}
        </Link>
      </div>
      {children}
    </Card>
  );
}

/** One card failing says so; the others are still there. */
const failed = (what: string) => <Alert>Couldn’t load {what}. Try again in a moment.</Alert>;

/** Transactions waiting for you: the one thing here to do rather than see. */
export function ToReview({ household }: { household: Household }) {
  const count =
    useQuery({ ...reviewCountQuery(household.id), enabled: household.you.role !== 'viewer' }).data
      ?.count ?? 0;
  if (count === 0) return null;
  return (
    <Card className="flex flex-wrap items-center gap-3">
      <p className="mr-auto text-sm">
        <span className="font-semibold">{count.toLocaleString()}</span> to review
      </p>
      <ButtonLink size="sm" to="/h/$householdId/review" params={{ householdId: household.id }}>
        Review
      </ButtonLink>
    </Card>
  );
}

/** Which budget the lens asks for: yours under Mine, else the household's, else the one there is. */
export const budgetFor = (budgets: BudgetSummary[], lens: Lens): BudgetSummary | undefined =>
  lens === 'me'
    ? budgets.find((b) => b.scope === 'mine')
    : lens === 'shared'
      ? budgets.find((b) => b.scope === 'household')
      : lens === 'all'
        ? (budgets.find((b) => b.scope === 'household') ?? budgets[0])
        : undefined; // someone else's is theirs alone (budgeting D3)

export function BudgetGlanceCard({ household, lens }: { household: Household; lens: Lens }) {
  const id = household.id;
  const month = thisBudgetMonth(household);
  const budgets = useQuery(budgetsQuery(id)).data ?? [];
  const budget = budgetFor(budgets, lens);
  const started = budget !== undefined && budget.startsMonth.slice(0, 7) <= month;
  const query = useQuery({
    ...budgetMonthQuery(id, budget?.id ?? '', month),
    enabled: started,
  });
  const groups = useQuery(categoriesQuery(id)).data ?? [];
  if (!budget || !started) return null;
  const nameOf = (c: string) =>
    groups.flatMap((g) => g.categories).find((x) => x.id === c)?.name ?? 'A category';
  const several = budgets.length > 1;
  const data = query.data;
  const g = data ? budgetGlance(data.view) : null;
  return (
    <GlanceCard
      title="Budget"
      note={
        <>
          {several ? (budget.scope === 'mine' ? 'Mine · ' : 'Ours · ') : ''}
          <DateText value={`${month}-01`} format="month" />
        </>
      }
      to={`/h/${id}/budget`}
      more="Budget"
    >
      {query.isError ? (
        failed('the budget')
      ) : !g || !data ? (
        <Skeleton className="h-24" />
      ) : (
        <dl className="text-sm">
          <Line label="Spent">
            <Amount minor={g.spentMinor} currency={data.currency} kind="liability" />
          </Line>
          <Line label="Left in your budget">
            <Amount
              minor={g.leftMinor}
              currency={data.currency}
              kind="balance"
              className="font-semibold"
            />
          </Line>
          {g.over.length ? (
            <Line
              label={`Over: ${g.over
                .slice(0, 3)
                .map((o) => nameOf(o.categoryId))
                .join(', ')}${g.over.length > 3 ? ` and ${g.over.length - 3} more` : ''}`}
            >
              <Amount
                minor={g.over.reduce((s, o) => s + o.byMinor, 0)}
                currency={data.currency}
                kind="liability"
                className="text-danger"
              />
            </Line>
          ) : null}
        </dl>
      )}
    </GlanceCard>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-border py-2 first:border-0 first:pt-0 last:pb-0">
      <dt className="min-w-0 text-muted">{label}</dt>
      <dd className="shrink-0">{children}</dd>
    </div>
  );
}

/** How many goals, bills and transactions fit a glance. */
const FEW = 4;

export function GoalsGlanceCard({ household, lens }: { household: Household; lens: Lens }) {
  const id = household.id;
  const query = useQuery(goalsQuery(id));
  if (lens.startsWith('member:')) return null; // someone else's goals are theirs (goals G15)
  const goals = (query.data?.goals ?? []).filter(
    (g) => !g.done && (lens === 'all' || g.scope === (lens === 'me' ? 'mine' : 'household')),
  );
  if (!query.isError && goals.length === 0) return null;
  return (
    <GlanceCard title="Goals" note="" to={`/h/${id}/goals`} more="Goals">
      {query.isError ? (
        failed('goals')
      ) : (
        <ul className="space-y-3 text-sm">
          {goals.slice(0, FEW).map((g) => {
            const share = g.targetMinor > 0 ? Math.min(1, g.progressMinor / g.targetMinor) : 0;
            const status = g.pace.status ? STATUS[g.pace.status] : null;
            return (
              <li key={g.id} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 truncate">{g.name}</span>
                  {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
                  <span className="ml-auto tabular-nums">{Math.floor(share * 100)}%</span>
                </div>
                <div aria-hidden className="h-1.5 rounded-full bg-surface-2">
                  <div
                    className={`h-full rounded-full ${status?.bar ?? 'bg-accent'}`}
                    style={{ width: `${share * 100}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {goals.length > FEW ? (
        <p className="text-xs text-muted">And {goals.length - FEW} more.</p>
      ) : null}
    </GlanceCard>
  );
}

const DAYS = 14;

/** What's due in the next two weeks, and anything late: as Bills & recurring has it. */
export function comingUp(occurrences: RecurringOccurrence[], today: string) {
  const until = addDays(today, DAYS - 1);
  return occurrences
    .filter((o) => o.status === 'late' || (o.status === 'due' && o.due >= today && o.due <= until))
    .sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name));
}

export function ComingUpCard({ household }: { household: Household }) {
  const id = household.id;
  const today = useToday();
  const month = today.slice(0, 7);
  const next = addDays(today, DAYS - 1).slice(0, 7);
  const first = useQuery(recurringMonthQuery(id, month));
  const second = useQuery({ ...recurringMonthQuery(id, next), enabled: next !== month });
  const pending = first.isPending || (next !== month && second.isPending);
  const isError = first.isError || second.isError;
  const due = comingUp(
    [
      ...(first.data?.occurrences ?? []),
      ...(next !== month ? (second.data?.occurrences ?? []) : []),
    ],
    today,
  );
  if (pending || (!isError && due.length === 0)) return null;
  return (
    <GlanceCard title="Coming up" note={`next ${DAYS} days`} to={`/h/${id}/recurring`} more="Bills">
      {isError ? (
        failed('what’s coming up')
      ) : (
        <ul className="text-sm">
          {due.slice(0, FEW + 1).map((o) => (
            <li
              key={`${o.seriesId ?? o.accountId}:${o.due}`}
              className="flex items-baseline justify-between gap-3 border-t border-border py-2 first:border-0 first:pt-0 last:pb-0"
            >
              <span className="min-w-0">
                <span className="block truncate">
                  {o.name}
                  {o.kind === 'statement' ? ' statement' : ''}
                </span>
                <span className="text-xs text-muted">
                  {o.status === 'late' ? (
                    <span className="font-medium text-danger">Late, </span>
                  ) : null}
                  <DateText value={o.due} format="date" />
                </span>
              </span>
              {o.expectedMinor === null ? null : (
                <Amount minor={o.expectedMinor} currency={o.currency} />
              )}
            </li>
          ))}
        </ul>
      )}
      {due.length > FEW + 1 ? (
        <p className="text-xs text-muted">And {due.length - FEW - 1} more.</p>
      ) : null}
    </GlanceCard>
  );
}

export function RecentCard({
  household,
  members,
  lens,
  showLens,
}: {
  household: Household;
  members: HouseholdMember[];
  lens: Lens;
  showLens: boolean;
}) {
  const id = household.id;
  const query = useInfiniteQuery(transactionsQuery(id, { lens }));
  const groups = useQuery(categoriesQuery(id)).data ?? [];
  const recent = (query.data?.pages[0]?.data ?? []).slice(0, FEW + 1);
  if (!query.isError && recent.length === 0) return null;
  const nameOf = (c: string | null) =>
    groups.flatMap((g) => g.categories).find((x) => x.id === c)?.name ?? 'Uncategorized';
  return (
    <GlanceCard
      title="Recent transactions"
      note=""
      to={`/h/${id}/transactions${lens === 'all' ? '' : `?lens=${encodeURIComponent(lens)}`}`}
      more="All transactions"
    >
      {query.isError ? (
        failed('transactions')
      ) : (
        <ul className="text-sm">
          {recent.map((t) => (
            <li
              key={t.id}
              className="flex items-center gap-3 border-t border-border py-2 first:border-0 first:pt-0 last:pb-0"
            >
              <MerchantLogo t={t} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{t.displayName}</span>
                <span className="block truncate text-xs text-muted">
                  <DateText value={t.date} format="date" /> · {nameOf(t.categoryId)}
                  {showLens ? ` · ${forLabel(t, members)}` : ''}
                </span>
              </span>
              <Amount minor={t.amountMinor} currency={t.currency} />
            </li>
          ))}
        </ul>
      )}
    </GlanceCard>
  );
}
