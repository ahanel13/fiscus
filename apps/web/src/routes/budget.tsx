// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type BudgetCategoryHistory,
  type BudgetMonth,
  type BudgetScope,
  type BudgetSummary,
  type BudgetYear,
  type CategoryGroup,
  type CategoryLimitRow,
  type CategoryLimitsMonth,
  type FillMonth,
  type FillPreview,
  type FlexMonth,
  type HouseholdMember,
  type IncomeRow,
  type PercentageMonth,
  type ScopePreview,
  type StrategyPreview,
  type Household,
  type Transaction,
  type ZeroBasedMonth,
  budgetMonthOf,
  dayCount,
  formatMoney,
  minorUnitExponent,
} from '@fiscus/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { ChevronLeft, ChevronRight, Eye, EyeOff, MoreHorizontal, PiggyBank } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  budgetMonthQuery,
  budgetsQuery,
  budgetSuggestionQuery,
  budgetTemplatesQuery,
  categoriesQuery,
  goalsQuery,
  householdQuery,
  membersQuery,
} from '../api/queries.js';
import { Amount } from '../components/Amount.js';
import { CategoryName } from '../components/CategoryName.js';
import { EmptyState } from '../components/EmptyState.js';
import { GoalPicture, type GoalLook, goalPhotoUrl } from '../components/GoalPicture.js';
import { PageHeader } from '../components/PageHeader.js';
import { longDate, monthDates, ordinal, thisBudgetMonth } from '../lib/budget-months.js';
import {
  Alert,
  AmountInput,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogActions,
  LoadingRegion,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Radio,
  RadioCard,
  RadioGroup,
  SegmentedControl,
  Select,
  SelectItem,
  SelectSection,
  Skeleton,
  Switch,
  TextField,
  toast,
} from '../components/ui.js';
import { AllowanceAmount, allowanceIn, Allowances } from './budget-allowances.js';

// Budget (#103, budgeting walkthrough §2–§3.1): the one-step start, then a month of category
// limits. One budget shows no scope at all (D21); with two, an Ours · Mine switch (D16).

const base = (householdId: string) => `/api/v1/households/${householdId}`;

/** `YYYY-MM`, `n` months from `month`. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** The budget month today is in, from the household's start day (#71). */
const thisMonth = thisBudgetMonth;

const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** Today on this device, `YYYY-MM-DD`. */
const localToday = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * How far through a month today is, 0–1, from the dates the api resolved for it (ADR 0011, #71):
 * null for any other month.
 */
export function monthProgress(
  m: Pick<BudgetMonth, 'from' | 'periodEnd'>,
  today = localToday(),
): number | null {
  if (today < m.from || today > m.periodEnd) return null;
  return dayCount(m.from, today) / dayCount(m.from, m.periodEnd);
}

export function BudgetPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const search = useSearch({ strict: false }) as {
    month?: string;
    scope?: string;
    view?: string;
    year?: string;
    /** Starting the other budget: `mine` or `household` (D21, D23). */
    add?: string;
  };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const list = useQuery(budgetsQuery(householdId));
  const month = /^\d{4}-\d{2}$/.test(search.month ?? '') ? search.month! : thisMonth(household);

  if (list.isPending) {
    return (
      <>
        <PageHeader title="Budget" showLens={false} members={members} />
        <LoadingRegion label="Loading the budget">
          <div className="mx-auto max-w-5xl space-y-3 p-4 md:p-8">
            <Skeleton className="h-20" />
            <Skeleton className="h-64" />
          </div>
        </LoadingRegion>
      </>
    );
  }
  if (list.isError) {
    return (
      <>
        <PageHeader title="Budget" showLens={false} members={members} />
        <div className="mx-auto max-w-5xl p-4 md:p-8">
          <Alert>Couldn’t load the budget. Try again in a moment.</Alert>
        </div>
      </>
    );
  }
  const budgets = list.data;
  const adding =
    (search.add === 'mine' || search.add === 'household') &&
    !budgets.some((b) => b.scope === search.add)
      ? (search.add as BudgetScope)
      : null;
  const chosen =
    budgets.find((b) => b.scope === search.scope) ??
    budgets.find((b) => b.scope === 'mine') ??
    budgets[0];

  return (
    <>
      <PageHeader
        title="Budget"
        showLens={false}
        members={members}
        action={budgets.length > 1 ? <ScopeSwitch budgets={budgets} chosen={chosen!} /> : null}
      />
      <div className="mx-auto max-w-5xl space-y-5 px-4 pt-3 pb-6 sm:pt-6 md:px-8">
        {adding ? (
          <SetUp household={household} memberCount={members.length} scope={adding} />
        ) : chosen && search.view === 'year' ? (
          <YearView
            household={household}
            budget={chosen}
            year={Number(search.year) || fiscalYearOf(month, household.fiscalYearStartMonth)}
          />
        ) : chosen ? (
          <>
            <MonthView household={household} budget={chosen} month={month} />
            <ScopeActions
              household={household}
              budgets={budgets}
              budget={chosen}
              members={members}
            />
          </>
        ) : (
          <SetUp household={household} memberCount={members.length} />
        )}
      </div>
    </>
  );
}

/** Ours · Mine, only once there are two budgets to tell apart (D16). */
function ScopeSwitch({ budgets, chosen }: { budgets: BudgetSummary[]; chosen: BudgetSummary }) {
  const navigate = useNavigate();
  return (
    <SegmentedControl
      aria-label="Whose budget"
      options={budgets.map((b) => ({
        value: b.scope,
        label: b.scope === 'mine' ? 'Mine' : 'Ours',
      }))}
      value={chosen.scope}
      onChange={(scope) =>
        void navigate({
          to: '.',
          search: (prev: Record<string, unknown>) => ({ ...prev, scope }),
          replace: true,
        })
      }
    />
  );
}

// ── Whose budget (§7, §7a) ───────────────────────────────────────────────────────────────

/**
 * What the household's shape offers next (D21, D23, D25): sharing your budget or adding a shared
 * one once there are two of you, adding your own beside a shared one in Hybrid, and making a
 * shared budget yours once you're on your own.
 */
function ScopeActions({
  household,
  budgets,
  budget,
  members,
}: {
  household: Household;
  budgets: BudgetSummary[];
  budget: BudgetSummary;
  members: HouseholdMember[];
}) {
  const navigate = useNavigate();
  const [changing, setChanging] = useState<BudgetScope | null>(null);
  if (household.you.role === 'viewer') return null;
  const people = members.length;
  const has = (scope: BudgetScope) => budgets.some((b) => b.scope === scope);
  const add = (scope: BudgetScope) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, add: scope }),
    });
  let offer: { text: string; label: string; onPress: () => void } | null = null;
  if (budget.scope === 'mine' && people > 1 && !has('household')) {
    offer =
      household.financeStyle === 'combined'
        ? {
            text: 'It’s all yours together now. Share this budget, and it becomes the household’s, with its amounts and history.',
            label: 'Share my budget',
            onPress: () => setChanging('household'),
          }
        : {
            text: 'Plan what you share: a shared budget counts what’s for two or more of you. This one stays yours.',
            label: 'Start a shared budget',
            onPress: () => add('household'),
          };
  } else if (budget.scope === 'household' && people === 1 && !has('mine')) {
    offer = {
      text: 'You’re the only one here now, so a shared budget counts nothing. Make it yours, keeping its amounts and history.',
      label: 'Make it mine',
      onPress: () => setChanging('mine'),
    };
  } else if (
    budget.scope === 'household' &&
    people > 1 &&
    household.financeStyle === 'hybrid' &&
    !has('mine')
  ) {
    offer = {
      text: 'Want a budget for what’s yours alone? Only you see it.',
      label: 'Add a budget of your own',
      onPress: () => add('mine'),
    };
  }
  if (!offer) return null;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <p className="max-w-2xl text-sm text-muted">{offer.text}</p>
        <Button variant="secondary" size="sm" onPress={offer.onPress}>
          {offer.label}
        </Button>
      </div>
      {changing ? (
        <ScopeDialog
          householdId={household.id}
          currency={household.baseCurrency}
          budget={budget}
          target={changing}
          onClose={() => setChanging(null)}
        />
      ) : null}
    </>
  );
}

/** Share my budget, or Make it mine (D25), after a look at what it would count this month. */
function ScopeDialog({
  householdId,
  currency,
  budget,
  target,
  onClose,
}: {
  householdId: string;
  currency: string;
  budget: BudgetSummary;
  target: BudgetScope;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const preview = useQuery({
    queryKey: ['households', householdId, 'budgets', budget.id, 'scope-preview', target],
    queryFn: async () =>
      (
        await api<{ data: ScopePreview }>(
          'GET',
          `${base(householdId)}/budgets/${budget.id}/scope-preview?scope=${target}`,
        )
      ).data,
  });
  const save = useMutation({
    mutationFn: () =>
      api('PUT', `${base(householdId)}/budgets/${budget.id}/scope`, { body: { scope: target } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'budgets'] });
      void navigate({
        to: '.',
        search: (prev: Record<string, unknown>) => ({ ...prev, scope: target }),
        replace: true,
      });
      toast(
        target === 'household' ? 'Your budget is the household’s now.' : 'The budget is yours now.',
      );
      onClose();
    },
  });
  const err = (save.error ?? preview.error) as ApiError | null;
  const p = preview.data;
  const money = (minor: number) => <Amount minor={minor} currency={currency} kind="balance" />;
  const moneyIn = (v: ScopePreview['before'], scope: BudgetScope) =>
    v.incomeMinor + (scope === 'household' ? v.contributionsMinor : 0);
  const from = budget.scope;
  return (
    <Dialog
      title={target === 'household' ? 'Share my budget' : 'Make it mine'}
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <p className="text-sm">
          {target === 'household'
            ? 'It becomes the household’s budget: everyone in the household sees it, and owners and members can change it. It counts what’s for two or more of you, in every month.'
            : 'It becomes your own budget: only you see it. It counts what’s yours, in every month.'}
        </p>
        <p className="text-sm text-muted">
          Its way of budgeting, its amounts and its past months stay as they are.
        </p>
        {preview.isPending ? (
          <Skeleton className="h-20" />
        ) : p ? (
          <div className="space-y-1 rounded-xl border border-border p-3 text-sm">
            <p className="font-medium">In {monthName(p.month)}</p>
            <p className="flex justify-between gap-4">
              <span className="text-muted">Spent</span>
              <span>
                {money(p.before.totals.spentMinor)} → {money(p.after.totals.spentMinor)}
              </span>
            </p>
            <p className="flex justify-between gap-4">
              <span className="text-muted">Money in</span>
              <span>
                {money(moneyIn(p.before, from))} → {money(moneyIn(p.after, target))}
              </span>
            </p>
          </div>
        ) : null}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isPending={save.isPending} isDisabled={!p} onPress={() => save.mutate()}>
            {target === 'household' ? 'Share my budget' : 'Make it mine'}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// ── Setting up (§2, D5) ──────────────────────────────────────────────────────────────────────

function SetUp({
  household,
  memberCount,
  scope,
}: {
  household: Household;
  memberCount: number;
  /** The other budget, asked for (D23); otherwise the finance style decides (D21). */
  scope?: BudgetScope;
}) {
  const householdId = household.id;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const suggestion = useQuery(budgetSuggestionQuery(householdId, scope));
  // A shared budget with nothing shared to start from: is it all on accounts that are yours alone?
  const nothingShared =
    suggestion.data?.scope === 'household' && suggestion.data.average.length === 0;
  const yours = useQuery({ ...budgetSuggestionQuery(householdId, 'mine'), enabled: nothingShared });
  const [reviewing, setReviewing] = useState(false);
  const canEdit = household.you.role !== 'viewer';
  const start = useMutation({
    mutationFn: (amounts: { categoryId: string; amountMinor: number }[]) =>
      api('POST', `${base(householdId)}/budgets`, {
        body: { amounts, ...(scope ? { scope } : {}) },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'budgets'] });
      if (scope) {
        void navigate({
          to: '.',
          search: (prev: Record<string, unknown>) => ({ ...prev, add: undefined, scope }),
          replace: true,
        });
      }
      toast(scope === 'household' ? 'The shared budget has started.' : 'Your budget has started.');
    },
    onError: (e) => toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' }),
  });

  if (!canEdit) {
    return (
      <EmptyState icon={PiggyBank} title="No budget yet">
        <p>When an owner or member sets one up, it shows here.</p>
      </EmptyState>
    );
  }
  const s = suggestion.data;
  const total = s?.average.reduce((sum, a) => sum + a.amountMinor, 0) ?? 0;
  if (reviewing && s) {
    return (
      <StartingAmounts
        household={household}
        suggestion={s}
        isPending={start.isPending}
        onCancel={() => setReviewing(false)}
        onStart={(amounts) => start.mutate(amounts)}
      />
    );
  }
  const scopeLine =
    s?.scope === 'household'
      ? 'A shared budget, for what’s yours and everyone’s together. Each of you can add a budget of your own later.'
      : memberCount > 1
        ? 'Your own budget: it counts what’s yours alone, and only you see it.'
        : null;
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-6">
        <h2 className="text-lg font-semibold">
          {scope === 'household'
            ? 'Start a shared budget'
            : scope === 'mine'
              ? 'Start a budget of your own'
              : 'Start a budget'}
        </h2>
        <p className="max-w-2xl text-sm text-muted">
          A budget is a plan for what you spend. Fiscus suggests a limit for each category from your
          last 3 months, and you can change every amount before you start, and any time after.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            isDisabled={!s || s.average.length === 0}
            isPending={suggestion.isPending}
            onPress={() => setReviewing(true)}
          >
            Start from the last 3 months
          </Button>
          <Button variant="secondary" isPending={start.isPending} onPress={() => start.mutate([])}>
            Start from zero
          </Button>
          {scope ? (
            <Button
              variant="ghost"
              onPress={() =>
                void navigate({
                  to: '.',
                  search: (prev: Record<string, unknown>) => ({ ...prev, add: undefined }),
                  replace: true,
                })
              }
            >
              Not now
            </Button>
          ) : null}
        </div>
        {s && s.average.length > 0 ? (
          <p className="text-xs text-muted">
            About <Amount minor={total} currency={household.baseCurrency} kind="balance" /> a month
            across {s.average.length} {s.average.length === 1 ? 'category' : 'categories'}
          </p>
        ) : nothingShared && yours.data && yours.data.average.length > 0 ? (
          <div className="space-y-2 rounded-md border border-border p-3 text-sm">
            <p>
              None of your spending in the last 3 months is shared: it’s all on accounts that are
              yours alone, so a shared budget has nothing to start from. A budget of your own starts
              from what you spent, and a shared one can come later.
            </p>
            <Button
              variant="secondary"
              onPress={() =>
                void navigate({
                  to: '.',
                  search: (prev: Record<string, unknown>) => ({ ...prev, add: 'mine' }),
                  replace: true,
                })
              }
            >
              Start a budget of your own
            </Button>
          </div>
        ) : s ? (
          <p className="text-xs text-muted">
            There’s no spending in the last 3 months to start from yet: start from zero, and set
            limits as you go.
          </p>
        ) : null}
      </Card>
      {scopeLine ? <p className="text-sm text-muted">{scopeLine}</p> : null}
      <p className="text-xs text-muted">
        It starts as category limits: a limit per category, like most budgeting apps.
      </p>
    </div>
  );
}

function StartingAmounts({
  household,
  suggestion,
  isPending,
  onCancel,
  onStart,
}: {
  household: Household;
  suggestion: { average: { categoryId: string; amountMinor: number }[] };
  isPending: boolean;
  onCancel: () => void;
  onStart: (amounts: { categoryId: string; amountMinor: number }[]) => void;
}) {
  const groups = useQuery(categoriesQuery(household.id)).data ?? [];
  const [amounts, setAmounts] = useState(
    () => new Map(suggestion.average.map((a) => [a.categoryId, a.amountMinor as number | null])),
  );
  const total = [...amounts.values()].reduce<number>((s, v) => s + (v ?? 0), 0);
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold">Your starting budget</h2>
        <p className="text-sm text-muted">
          Each category’s average over the last 3 months, rounded. Change any of them, or clear one
          to leave it out.
        </p>
      </div>
      {groups.map((g) => {
        const here = g.categories.filter((c) => amounts.has(c.id));
        if (here.length === 0) return null;
        return (
          <section key={g.id} className="max-w-sm space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">{g.name}</h3>
            {here.map((c) => (
              <AmountInput
                key={c.id}
                label={c.name}
                currency={household.baseCurrency}
                value={amounts.get(c.id) ?? null}
                onChange={(v) => setAmounts(new Map(amounts).set(c.id, v))}
              />
            ))}
          </section>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <p className="mr-auto text-sm">
          <Amount
            minor={total}
            currency={household.baseCurrency}
            kind="balance"
            className="font-semibold"
          />{' '}
          <span className="text-muted">a month</span>
        </p>
        <Button variant="secondary" onPress={onCancel}>
          Back
        </Button>
        <Button
          isPending={isPending}
          onPress={() =>
            onStart(
              [...amounts]
                .filter(([, v]) => v !== null && v > 0)
                .map(([categoryId, amountMinor]) => ({ categoryId, amountMinor: amountMinor! })),
            )
          }
        >
          Start budgeting
        </Button>
      </div>
    </Card>
  );
}

// ── A month (§3, §3.1) ───────────────────────────────────────────────────────────────────────

function MonthStepper({
  household,
  month,
  startsMonth,
}: {
  household: Household;
  month: string;
  startsMonth: string;
}) {
  const navigate = useNavigate();
  const go = (m: string) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, month: m }),
      replace: true,
    });
  const current = thisMonth(household);
  const dates = monthDates(month, household.budgetMonthStartDay);
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Month">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Previous month"
        isDisabled={month <= startsMonth}
        onPress={() => go(addMonths(month, -1))}
      >
        <ChevronLeft aria-hidden className="size-4" />
      </Button>
      <span className="min-w-36 text-center text-sm font-medium" aria-live="polite">
        {monthName(month)}
        {dates ? <span className="block text-xs font-normal text-muted">{dates}</span> : null}
      </span>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next month"
        isDisabled={month >= addMonths(current, 12)}
        onPress={() => go(addMonths(month, 1))}
      >
        <ChevronRight aria-hidden className="size-4" />
      </Button>
      {month !== current ? (
        <Button variant="ghost" size="sm" onPress={() => go(current)}>
          This month
        </Button>
      ) : null}
    </div>
  );
}

function MonthView({
  household,
  budget,
  month,
}: {
  household: Household;
  budget: BudgetSummary;
  month: string;
}) {
  const shown = month < budget.startsMonth ? budget.startsMonth : month;
  const data = useQuery(budgetMonthQuery(household.id, budget.id, shown));
  const groups = useQuery(categoriesQuery(household.id)).data ?? [];
  const members = useQuery(membersQuery(household.id)).data ?? [];
  const [editing, setEditing] = useState<{ categoryId: string; row?: CategoryLimitRow } | null>(
    null,
  );
  const [open, setOpen] = useState<{
    categoryId: string;
    row?: CategoryLimitRow;
    income?: boolean;
  } | null>(null);
  const [yearly, setYearly] = useState<{ categoryId: string; yearlyMinor: number | null } | null>(
    null,
  );
  const [flexible, setFlexible] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [moving, setMoving] = useState<MoveStart | null>(null);
  const [splitting, setSplitting] = useState(false);
  const [filling, setFilling] = useState<FillMonth['source'] | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAll, setShowAll] = useShowUnbudgeted();
  const goTo = useGoToView();
  const strategy = data.data?.view.strategy ?? budget.strategy;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <MonthStepper household={household} month={shown} startsMonth={budget.startsMonth} />
        <div className="hidden flex-wrap items-center gap-2 sm:flex">
          <Badge>{STRATEGY_NAMES[strategy as StrategyName] ?? 'Category limits'}</Badge>
          <ViewLink view="year">Annual view</ViewLink>
          {data.data?.canEdit ? (
            <>
              <MenuTrigger>
                <Button variant="ghost" size="sm">
                  Fill amounts
                </Button>
                <Menu placement="bottom end">
                  <FillItems month={shown} onFill={setFilling} onSave={() => setSaving(true)} />
                </Menu>
              </MenuTrigger>
              <Button variant="ghost" size="sm" onPress={() => setSwitching(true)}>
                Change how you budget
              </Button>
            </>
          ) : null}
        </div>
        {/* On a phone, the same in a menu, so the month starts right below. */}
        <MenuTrigger>
          <Button variant="ghost" size="icon" aria-label="Budget options" className="sm:hidden">
            <MoreHorizontal aria-hidden className="size-5" />
          </Button>
          <Menu placement="bottom end">
            <MenuItem onAction={() => goTo('year')}>Annual view</MenuItem>
            {data.data?.canEdit ? (
              <>
                <MenuItem onAction={() => setSwitching(true)}>
                  Change how you budget ({STRATEGY_NAMES[strategy as StrategyName]})
                </MenuItem>
                <MenuSeparator />
                <FillItems month={shown} onFill={setFilling} onSave={() => setSaving(true)} />
              </>
            ) : null}
          </Menu>
        </MenuTrigger>
      </div>
      {data.isPending ? (
        <LoadingRegion label="Loading the month">
          <div className="space-y-3">
            <Skeleton className="h-20" />
            <Skeleton className="h-64" />
          </div>
        </LoadingRegion>
      ) : data.isError ? (
        <Alert>Couldn’t load {monthName(shown)}. Try again in a moment.</Alert>
      ) : data.data.view.strategy === 'flex' ? (
        <FlexBody
          data={data.data as BudgetMonth & { view: FlexMonth }}
          groups={groups}
          householdId={household.id}
          onOpen={setOpen}
          onYearly={data.data.canEdit ? setYearly : undefined}
          onFlexible={data.data.canEdit ? () => setFlexible(true) : undefined}
        />
      ) : data.data.view.strategy === 'percentage' ? (
        <PercentageBody
          data={data.data as BudgetMonth & { view: PercentageMonth }}
          groups={groups}
          householdId={household.id}
          onOpen={setOpen}
          onSplit={data.data.canEdit ? () => setSplitting(true) : undefined}
        />
      ) : data.data.view.strategy === 'zero_based' ? (
        <ZeroBasedBody
          data={data.data as BudgetMonth & { view: ZeroBasedMonth }}
          groups={groups}
          householdId={household.id}
          showAll={showAll}
          onShowAll={setShowAll}
          onOpen={setOpen}
          onMove={setMoving}
        />
      ) : (
        <MonthBody
          data={data.data as BudgetMonth & { view: CategoryLimitsMonth }}
          groups={groups}
          householdId={household.id}
          showAll={showAll}
          onShowAll={setShowAll}
          onOpen={setOpen}
        />
      )}
      {data.data ? <FromGoals data={data.data} groups={groups} /> : null}
      {data.data ? (
        <Allowances householdId={household.id} data={data.data} members={members} groups={groups} />
      ) : null}
      {yearly && data.data ? (
        <YearlyDialog
          householdId={household.id}
          month={data.data}
          categoryId={yearly.categoryId}
          yearlyMinor={yearly.yearlyMinor}
          name={categoryName(groups, yearly.categoryId)}
          onClose={() => setYearly(null)}
        />
      ) : null}
      {flexible && data.data?.view.strategy === 'flex' ? (
        <FlexibleDialog
          householdId={household.id}
          month={data.data}
          amountMinor={data.data.view.flexible.budgetedMinor}
          onClose={() => setFlexible(false)}
        />
      ) : null}
      {splitting && data.data?.view.strategy === 'percentage' ? (
        <SplitDialog
          householdId={household.id}
          data={data.data as BudgetMonth & { view: PercentageMonth }}
          onClose={() => setSplitting(false)}
        />
      ) : null}
      {moving && data.data?.view.strategy === 'zero_based' ? (
        <MoveDialog
          householdId={household.id}
          data={data.data as BudgetMonth & { view: ZeroBasedMonth }}
          groups={groups}
          start={moving}
          onClose={() => setMoving(null)}
        />
      ) : null}
      {filling && data.data ? (
        <FillDialog
          householdId={household.id}
          month={data.data}
          groups={groups}
          initial={filling}
          onClose={() => setFilling(null)}
        />
      ) : null}
      {saving && data.data ? (
        <TemplatesDialog
          householdId={household.id}
          month={data.data}
          onClose={() => setSaving(false)}
        />
      ) : null}
      {switching && data.data ? (
        <StrategyDialog
          household={household}
          month={data.data}
          onClose={() => setSwitching(false)}
        />
      ) : null}
      {open && data.data ? (
        <CategoryDrawer
          householdId={household.id}
          month={data.data}
          categoryId={open.categoryId}
          row={
            data.data.view.strategy === 'category' || data.data.view.strategy === 'zero_based'
              ? data.data.view.rows.find((r) => r.categoryId === open.categoryId)
              : open.row
          }
          income={
            open.income && data.data.view.strategy === 'category'
              ? (data.data.view.income.find((r) => r.categoryId === open.categoryId) ?? {
                  categoryId: open.categoryId,
                  budgetedMinor: 0,
                  receivedMinor: 0,
                })
              : undefined
          }
          name={categoryName(groups, open.categoryId)}
          canRollover={data.data.canEdit && data.data.view.strategy === 'category'}
          onEdit={
            data.data.canEdit && data.data.view.strategy === 'flex'
              ? () => {
                  setEditing(open);
                  setOpen(null);
                }
              : undefined
          }
          onClose={() => setOpen(null)}
        />
      ) : null}
      {editing && data.data ? (
        <LimitDialog
          householdId={household.id}
          month={data.data}
          categoryId={editing.categoryId}
          row={editing.row}
          name={categoryName(groups, editing.categoryId)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

const categoryName = (groups: CategoryGroup[], id: string) =>
  groups.flatMap((g) => g.categories).find((c) => c.id === id)?.name ?? 'A deleted category';

const SHOW_UNBUDGETED = 'fiscus.budget.showUnbudgeted';

/** Whether this viewer shows categories without a budget; remembered in this browser only. */
function useShowUnbudgeted(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem(SHOW_UNBUDGETED) === '1';
    } catch {
      return false;
    }
  });
  return [
    show,
    (next) => {
      setShow(next);
      try {
        if (next) localStorage.setItem(SHOW_UNBUDGETED, '1');
        else localStorage.removeItem(SHOW_UNBUDGETED);
      } catch {
        // Not remembered, but still shown.
      }
    },
  ];
}

const COLLAPSED = 'fiscus.budget.collapsed';

/** The groups you've folded up, by id (Income is `income`), remembered in this browser. */
function useCollapsed(): [ReadonlySet<string>, (id: string) => void] {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED) ?? '[]');
      return new Set(Array.isArray(saved) ? saved.filter((x) => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });
  return [
    collapsed,
    (id) => {
      const next = new Set(collapsed);
      if (!next.delete(id)) next.add(id);
      setCollapsed(next);
      try {
        localStorage.setItem(COLLAPSED, JSON.stringify([...next]));
      } catch {
        // Not remembered, but still folded.
      }
    },
  ];
}

/** A group's header: its name folds it up or opens it, and its totals show either way. */
function GroupHeader({
  id,
  name,
  open,
  onToggle,
  className = 'border-b',
  children,
}: {
  id: string;
  name: string;
  open: boolean;
  onToggle: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <h3
      className={clsx(
        'grid cursor-pointer items-center gap-3 border-border bg-bg px-4 py-2.5 text-sm font-semibold hover:bg-surface-2 max-sm:bg-surface max-sm:py-3',
        COLUMNS,
        // A total is narrower than the box it lines up with; its name gets the room.
        'max-sm:grid-cols-[minmax(0,1fr)_auto_4.5rem]',
        className,
      )}
      onClick={(e) => {
        if (!(e.target as Element).closest('button')) onToggle();
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="flex min-w-0 items-center gap-2 text-left"
      >
        <ChevronRight
          aria-hidden
          className={clsx('size-4 shrink-0 text-muted transition-transform', open && 'rotate-90')}
        />
        {/* On a phone, a long name takes a second line rather than losing its end. */}
        <span className="line-clamp-2 sm:truncate">{name}</span>
      </button>
      {children}
    </h3>
  );
}

const COLUMNS =
  'grid-cols-[minmax(0,1fr)_5rem_4.5rem] max-sm:gap-x-2 sm:grid-cols-[minmax(0,1fr)_8.5rem_7rem_8rem]';

/** A group, or a note, as a card of its own on a phone; on wider screens, a part of one card. */
const PHONE_CARD =
  'max-sm:overflow-hidden max-sm:rounded-xl max-sm:border max-sm:border-border max-sm:bg-surface';

/**
 * A month of category limits, grouped as Monarch does: income on its own, then each spending
 * group with its totals. Categories without a budget are hidden unless asked for, and what they
 * spent is still counted below (D6). Every budgeted amount is edited in place.
 */
function MonthBody({
  data,
  groups,
  householdId,
  showAll,
  onShowAll: setShowAll,
  onOpen,
}: {
  data: BudgetMonth & { view: CategoryLimitsMonth };
  groups: CategoryGroup[];
  householdId: string;
  showAll: boolean;
  onShowAll: (show: boolean) => void;
  onOpen: (e: { categoryId: string; row?: CategoryLimitRow; income?: boolean }) => void;
}) {
  const { view, currency, month } = data;
  const progress = monthProgress(data);
  const [collapsed, toggle] = useCollapsed();
  const [shownIn, setShownIn] = useState<ReadonlySet<string>>(new Set());
  const rows = new Map(view.rows.map((r) => [r.categoryId, r]));
  const unbudgeted = new Map(view.notBudgeted.map((n) => [n.categoryId, n.spentMinor]));
  const income = new Map(view.income.map((r) => [r.categoryId, r]));
  // "Don't budget": not in any group, nor among the unbudgeted; listed below to bring back.
  const excluded = new Set(data.excluded);
  const leftOut = groups.flatMap((g) => g.categories).filter((c) => excluded.has(c.id));
  const uncategorized = groups
    .flatMap((g) => g.categories)
    .find((c) => c.systemKey === 'uncategorized')?.id;
  const [quietOpen, setQuietOpen] = useState(false);
  // In whole units, as Monarch shows a budget: the cents are in each category's drawer.
  const money = (minor: number, className?: string) => (
    <Amount minor={minor} currency={currency} kind="balance" whole className={className} />
  );
  const amount = (categoryId: string, name: string, value: number) => (
    <BudgetAmount
      key={`${categoryId}:${value}`}
      householdId={householdId}
      data={data}
      categoryId={categoryId}
      name={name}
      value={value}
    />
  );

  const incomeGroups = groups.filter((g) => g.kind === 'income');
  const incomeShown = incomeGroups
    .flatMap((g) => g.categories)
    .filter((c) => showAll || income.has(c.id));
  const received = view.income.reduce((s, r) => s + r.receivedMinor, 0);
  // Each group shows its budgeted categories; the rest are a click away in the group, or all at
  // once with the switch.
  const spending = groups
    .filter((g) => g.kind !== 'income' && g.kind !== 'transfer')
    .map((g) => {
      const all = g.categories.filter(
        (c) =>
          c.id !== uncategorized &&
          !excluded.has(c.id) &&
          (!c.archived || rows.has(c.id) || unbudgeted.has(c.id)),
      );
      const others = data.canEdit ? all.filter((c) => !rows.has(c.id)) : [];
      const showOthers = showAll || shownIn.has(g.id);
      return {
        group: g,
        // Budgeted first; unbudgeted ones join below them, so showing them moves nothing.
        categories: [...all.filter((c) => rows.has(c.id)), ...(showOthers ? others : [])],
        others: showAll ? [] : others,
        showOthers,
      };
    })
    .filter((g) => g.categories.length > 0 || g.others.length > 0)
    .map((g) => ({ ...g, quiet: !g.categories.some((c) => rows.has(c.id)) }));
  // Groups with nothing budgeted go last; on a phone, folded away under "Other groups".
  const quiet = spending.filter((g) => g.quiet);
  const hiddenSpent = view.notBudgeted.filter((n) => n.categoryId !== uncategorized);
  const uncategorizedSpent = uncategorized ? unbudgeted.get(uncategorized) : undefined;
  const toBudget = leftToBudget(data);

  return (
    <>
      {view.totals.incomeBudgetedMinor > 0 ? (
        // On a phone, what's left to give a job stays in sight as you scroll, as in Monarch.
        <p
          className={clsx(
            'sticky top-0 z-10 -mx-4 flex items-center justify-between gap-3 px-4 py-2.5 font-semibold sm:hidden',
            toBudget > 0
              ? 'bg-accent-soft text-accent-text'
              : toBudget < 0
                ? 'bg-danger-soft text-danger'
                : 'bg-surface-2',
          )}
        >
          <span>{toBudget < 0 ? 'Over budget' : 'Left to budget'}</span>
          {money(Math.abs(toBudget))}
        </p>
      ) : null}

      <Summary
        data={data}
        progress={progress}
        open={!collapsed.has('summary')}
        onToggle={() => toggle('summary')}
      />

      {data.canEdit ? (
        <div className="flex justify-end">
          <Switch isSelected={showAll} onChange={setShowAll}>
            Show unbudgeted categories
          </Switch>
        </div>
      ) : null}

      {incomeShown.length ? (
        <div className="rounded-xl border border-border bg-surface max-sm:space-y-3 max-sm:border-0 max-sm:bg-transparent sm:overflow-hidden">
          <div
            className={clsx(
              'grid gap-3 border-b border-border px-4 py-2 text-xs font-semibold text-muted max-sm:border-0 max-sm:pb-0',
              COLUMNS,
            )}
          >
            <span className="max-sm:text-base max-sm:text-fg">Income</span>
            <span className="self-end text-right">Budgeted</span>
            <span className="hidden text-right sm:block">Received</span>
            <span className="self-end text-right">Left</span>
          </div>
          <div className={PHONE_CARD}>
            {collapsed.has('income') ? null : (
              <ul id="budget-group-income" className="divide-y divide-border">
                {incomeShown.map((c) => {
                  const r = income.get(c.id) ?? { budgetedMinor: 0, receivedMinor: 0 };
                  const remaining = r.budgetedMinor - r.receivedMinor;
                  return (
                    // As a spending row: the whole row opens its drawer, except the amount.
                    <li
                      key={c.id}
                      className={clsx(
                        'grid cursor-pointer items-center gap-3 px-4 py-2 hover:bg-surface-2',
                        COLUMNS,
                      )}
                      onClick={(e) => {
                        if (!(e.target as Element).closest('input, button, a'))
                          onOpen({ categoryId: c.id, income: true });
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onOpen({ categoryId: c.id, income: true })}
                        className="min-w-0 py-1 text-left"
                        aria-label={`${c.name}: what came in, and its budget`}
                      >
                        <span className="block truncate text-sm font-medium">
                          <CategoryName c={c} />
                        </span>
                        <span className="block text-xs text-muted sm:hidden">
                          {money(r.receivedMinor)} received
                        </span>
                      </button>
                      {amount(c.id, c.name, r.budgetedMinor)}
                      <span className="hidden text-right text-sm sm:block">
                        {money(r.receivedMinor)}
                      </span>
                      <span className="text-right text-sm">
                        {r.budgetedMinor === 0 ? (
                          <span className="text-muted">—</span>
                        ) : remaining < 0 ? (
                          <span className="text-accent-text">{money(-remaining)} more</span>
                        ) : (
                          money(remaining)
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            <GroupHeader
              id="budget-group-income"
              name="Total"
              className="border-t"
              open={!collapsed.has('income')}
              onToggle={() => toggle('income')}
            >
              <span className="text-right">{money(view.totals.incomeBudgetedMinor)}</span>
              <span className="hidden text-right sm:block">{money(received)}</span>
              <span className="text-right">
                <span className="sm:hidden">
                  {money(Math.max(0, view.totals.incomeBudgetedMinor - received))}
                </span>
              </span>
            </GroupHeader>
          </div>
        </div>
      ) : null}

      {/* On a phone, each group is a card of its own under one row of headings. */}
      <div className="rounded-xl border border-border bg-surface max-sm:space-y-3 max-sm:border-0 max-sm:bg-transparent sm:overflow-hidden">
        <div
          className={clsx(
            'grid gap-3 border-b border-border px-4 py-2 text-xs font-semibold text-muted max-sm:border-0 max-sm:pb-0',
            COLUMNS,
          )}
        >
          <span className="max-sm:text-base max-sm:text-fg">Expenses</span>
          <span className="self-end text-right">Budgeted</span>
          <span className="hidden text-right sm:block">Spent</span>
          <span className="self-end text-right">Left</span>
        </div>
        {view.rows.length === 0 ? (
          <p className={clsx('border-b border-border px-4 py-6 text-sm text-muted', PHONE_CARD)}>
            No category has a budget in {monthName(month)}.
            {data.canEdit ? ' Show a group’s unbudgeted categories to set some.' : ''}
          </p>
        ) : null}
        {[...spending.filter((g) => !g.quiet), ...quiet].map(
          ({ group, categories, others, showOthers, quiet: isQuiet }, i, all) => {
            const here = categories.map((c) => rows.get(c.id)).filter((r) => r !== undefined);
            const total = (f: (r: CategoryLimitRow) => number) =>
              here.reduce((s, r) => s + f(r), 0);
            const left = total((r) => r.leftMinor);
            const open = !collapsed.has(group.id);
            return (
              <Fragment key={group.id}>
                {isQuiet && !all[i - 1]?.quiet ? (
                  <button
                    type="button"
                    aria-expanded={quietOpen}
                    onClick={() => setQuietOpen(!quietOpen)}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-border px-4 py-3 text-sm font-semibold hover:bg-surface-2 sm:hidden"
                  >
                    <ChevronRight
                      aria-hidden
                      className={clsx(
                        'size-4 transition-transform',
                        quietOpen ? '-rotate-90' : 'rotate-90',
                      )}
                    />
                    {quietOpen ? 'Hide' : 'Other'} groups ({quiet.length})
                  </button>
                ) : null}
                <section className={clsx(PHONE_CARD, isQuiet && !quietOpen && 'max-sm:hidden')}>
                  <GroupHeader
                    id={`budget-group-${group.id}`}
                    name={group.name}
                    className={open ? 'border-b' : 'border-b max-sm:border-b-0'}
                    open={open}
                    onToggle={() => {
                      // Folding a group puts its unbudgeted categories away too.
                      if (open && shownIn.has(group.id)) {
                        const next = new Set(shownIn);
                        next.delete(group.id);
                        setShownIn(next);
                      }
                      toggle(group.id);
                    }}
                  >
                    <span className="text-right">{money(total((r) => r.budgetedMinor))}</span>
                    <span className="hidden text-right sm:block">
                      {money(total((r) => r.spentMinor))}
                    </span>
                    <span className={clsx('text-right', left < 0 && 'text-danger')}>
                      {money(left)}
                    </span>
                  </GroupHeader>
                  {open ? (
                    <ul
                      id={`budget-group-${group.id}`}
                      className="divide-y divide-border border-b border-border max-sm:border-b-0"
                    >
                      {categories.map((c) => {
                        const r = rows.get(c.id);
                        return (
                          <li key={c.id}>
                            <LimitRow
                              name={c.name}
                              icon={c.icon}
                              row={r}
                              spentMinor={r?.spentMinor ?? unbudgeted.get(c.id) ?? 0}
                              currency={currency}
                              progress={progress}
                              amount={
                                data.canEdit
                                  ? amount(c.id, c.name, r?.budgetedMinor ?? 0)
                                  : money(r?.budgetedMinor ?? 0, 'text-sm')
                              }
                              onOpen={() => onOpen({ categoryId: c.id, row: r })}
                              fromGoals={data.fromGoals.filter((g) => g.categoryId === c.id)}
                            />
                          </li>
                        );
                      })}
                      {others.length ? (
                        <li>
                          <button
                            type="button"
                            className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-muted hover:bg-surface-2 hover:text-fg"
                            aria-expanded={showOthers}
                            onClick={() => {
                              const next = new Set(shownIn);
                              if (!next.delete(group.id)) next.add(group.id);
                              setShownIn(next);
                            }}
                          >
                            {showOthers ? (
                              <EyeOff aria-hidden className="size-3.5" />
                            ) : (
                              <Eye aria-hidden className="size-3.5" />
                            )}
                            {showOthers ? 'Hide' : 'Show'} {others.length} unbudgeted
                          </button>
                        </li>
                      ) : null}
                    </ul>
                  ) : null}
                </section>
              </Fragment>
            );
          },
        )}
        <GoalLines householdId={householdId} data={data} rows={view.goals} />
        {uncategorizedSpent ? (
          <div
            className={clsx(
              'flex flex-wrap items-center gap-3 border-t border-border px-4 py-3 text-sm',
              PHONE_CARD,
            )}
          >
            <span className="min-w-0 flex-1">
              Uncategorized <span className="text-muted">· needs a category</span>
            </span>
            {money(uncategorizedSpent)}
            <Link
              to={`/h/${householdId}/review`}
              className="font-medium text-accent-text underline"
            >
              Review
            </Link>
          </div>
        ) : null}
        {!showAll && hiddenSpent.length ? (
          <div
            className={clsx(
              'flex flex-wrap items-center gap-3 border-t border-border px-4 py-3 text-sm text-muted',
              PHONE_CARD,
            )}
          >
            <span className="min-w-0 flex-1">
              {money(hiddenSpent.reduce((s, n) => s + n.spentMinor, 0))} spent in{' '}
              {hiddenSpent.length} {hiddenSpent.length === 1 ? 'category' : 'categories'} without a
              budget
            </span>
            {data.canEdit ? (
              <Button variant="ghost" size="sm" onPress={() => setShowAll(true)}>
                Show them
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {leftOut.length ? (
        <p className="px-1 text-sm text-muted">
          Not budgeted:{' '}
          {leftOut.map((c, i) => (
            <span key={c.id}>
              {i ? ', ' : null}
              <button
                type="button"
                className="underline hover:text-fg"
                onClick={() => onOpen({ categoryId: c.id })}
              >
                {c.name}
              </button>
            </span>
          ))}
          .
        </p>
      ) : null}
    </>
  );
}

/** A category's budget for the month, typed straight into the row; saved on Enter or leaving it. */
function BudgetAmount({
  householdId,
  data,
  categoryId,
  goalId,
  name,
  value,
  applyTo = 'future',
}: {
  householdId: string;
  data: BudgetMonth;
  categoryId?: string;
  /** A goal's line instead: its plan, from this month on (G16). */
  goalId?: string;
  name: string;
  value: number;
  /** This month and the ones after it (the default, as in a row), or this month only. */
  applyTo?: 'month' | 'future';
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState<number | null>(value || null);
  const save = useMutation({
    mutationFn: (amountMinor: number) =>
      api(
        'PUT',
        `${base(householdId)}/budgets/${data.budget.id}/months/${data.month}/${
          goalId ? `goals/${goalId}` : `amounts/${categoryId}`
        }`,
        { body: { amountMinor, applyTo } },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', data.budget.id],
      });
      if (goalId)
        await queryClient.invalidateQueries({ queryKey: goalsQuery(householdId).queryKey });
    },
    onError: (e) => {
      setAmount(value || null);
      toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' });
    },
  });
  // An allowance's category has the allowance as its amount (D15), set under Allowances.
  if (allowanceIn(data, categoryId)) return <AllowanceAmount data={data} value={value} />;
  return (
    <AmountInput
      aria-label={`${name}: budget for ${monthName(data.month)}`}
      currency={data.currency}
      value={amount}
      placeholder="—"
      trimZeroCents
      // Not disabled while it saves: that would drop focus, out of the drawer too.
      onChange={(next) => {
        setAmount(next);
        if ((next ?? 0) !== value) save.mutate(next ?? 0);
      }}
      onFocus={(e) => (e.target as HTMLInputElement).select()}
    />
  );
}

/** A goal's line as each strategy gives it: zero-based adds what carried from last month. */
interface GoalLineView {
  goalId: string;
  budgetedMinor: number;
  movedMinor: number;
  leftMinor: number;
  rolledInMinor?: number;
}

/**
 * The Goals group (goals and budgets G4, G5; goals walkthrough §6): each goal's plan, which is its
 * line and is typed in here (G16), against what reached its accounts this month, and what's still
 * to move. Never spending: a goal line never makes the budget over, and moving more is ahead.
 */
function GoalLines({
  householdId,
  data,
  rows,
  standalone = false,
}: {
  householdId: string;
  data: BudgetMonth;
  rows: GoalLineView[];
  /** Its own card, with its own headings (flex, where the other lines aren't in a table). */
  standalone?: boolean;
}) {
  const [collapsed, toggle] = useCollapsed();
  const { currency } = data;
  const goals = new Map(data.goals.map((g) => [g.id, g]));
  const shown = rows.filter((r) => goals.has(r.goalId));
  if (shown.length === 0) return null;
  const fmt = (minor: number) => formatMinor(minor, currency);
  const money = (minor: number, className?: string) => (
    <Amount minor={minor} currency={currency} kind="balance" whole className={className} />
  );
  const total = (f: (r: GoalLineView) => number) => shown.reduce((s, r) => s + f(r), 0);
  // What's still to move; a goal ahead doesn't make up for another behind.
  const left = total((r) => Math.max(0, r.leftMinor));
  const open = !collapsed.has('goals');
  const where = (g: BudgetMonth['goals'][number]) =>
    g.kind === 'pay_down'
      ? `over the minimum on ${g.accountNames[0] ?? 'its debt'}`
      : g.accountNames.length
        ? `to ${g.accountNames.join(' and ')}`
        : 'not funded yet';
  const group = (
    <section className={PHONE_CARD} aria-label="Goals">
      <GroupHeader
        id="budget-group-goals"
        name="Goals"
        className={open ? 'border-b' : 'border-b max-sm:border-b-0'}
        open={open}
        onToggle={() => toggle('goals')}
      >
        <span className="text-right">{money(total((r) => r.budgetedMinor))}</span>
        <span className="hidden text-right sm:block">{money(total((r) => r.movedMinor))}</span>
        <span className="text-right">{money(left)}</span>
      </GroupHeader>
      {open ? (
        <ul
          id="budget-group-goals"
          className="divide-y divide-border border-b border-border max-sm:border-b-0"
        >
          {shown.map((r) => {
            const g = goals.get(r.goalId)!;
            const short = r.leftMinor < 0;
            return (
              <li key={r.goalId} className={clsx('grid items-center gap-3 px-4 py-2', COLUMNS)}>
                <div className="flex min-w-0 items-center gap-2.5">
                  {/* On a phone the name gets the room. */}
                  <span className="contents max-sm:hidden">
                    <GoalPicture
                      size="xs"
                      look={{
                        icon: g.icon as GoalLook['icon'],
                        color: g.color,
                        photo: g.imageVersion
                          ? goalPhotoUrl(householdId, g.id, g.imageVersion)
                          : null,
                      }}
                    />
                  </span>
                  <div className="min-w-0 py-0.5">
                    <Link
                      to={`/h/${householdId}/goals`}
                      className="block truncate text-sm font-medium hover:underline"
                    >
                      {g.name}
                      {g.archived ? <Badge className="ml-2">Archived</Badge> : null}
                    </Link>
                    <span className="block truncate text-xs text-muted">
                      {where(g)}
                      <span className="sm:hidden"> · {fmt(r.movedMinor)} moved</span>
                      {r.rolledInMinor ? ` · ${fmt(r.rolledInMinor)} carried` : ''}
                    </span>
                  </div>
                </div>
                {data.canEdit && !g.archived ? (
                  <BudgetAmount
                    key={`${g.id}:${r.budgetedMinor}`}
                    householdId={householdId}
                    data={data}
                    goalId={g.id}
                    name={g.name}
                    value={r.budgetedMinor}
                  />
                ) : (
                  money(r.budgetedMinor, 'text-right text-sm')
                )}
                <span className="hidden text-right text-sm sm:block">{money(r.movedMinor)}</span>
                <span className="text-right text-sm">
                  {r.budgetedMinor === 0 && r.movedMinor === 0 && !r.rolledInMinor ? (
                    <span className="text-muted">—</span>
                  ) : short ? (
                    <span className="text-accent-text">
                      <span className="sm:hidden">+</span>
                      {money(-r.leftMinor)}
                      <span className="hidden sm:inline"> ahead</span>
                    </span>
                  ) : (
                    <span className={r.leftMinor === 0 ? 'text-muted' : undefined}>
                      {money(r.leftMinor)}
                      {r.leftMinor ? (
                        <span className="hidden text-xs text-muted sm:inline"> to move</span>
                      ) : null}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className="px-4 py-2.5 text-xs text-muted">
        A goal’s plan is its line here, and changes with it. Money moved into a goal’s accounts
        counts as moved (split by their claims when an account backs more than one), and what’s paid
        on a debt over its minimum. Goals are never spending.
      </p>
    </section>
  );
  if (!standalone) return group;
  return (
    <div className="rounded-xl border border-border bg-surface max-sm:space-y-3 max-sm:border-0 max-sm:bg-transparent sm:overflow-hidden">
      <div
        className={clsx(
          'grid gap-3 border-b border-border px-4 py-2 text-xs font-semibold text-muted max-sm:border-0 max-sm:pb-0',
          COLUMNS,
        )}
      >
        <span className="max-sm:text-base max-sm:text-fg">Saving and paying down</span>
        <span className="self-end text-right">Planned</span>
        <span className="hidden text-right sm:block">Moved</span>
        <span className="self-end text-right">Left</span>
      </div>
      {group}
    </div>
  );
}

/**
 * The month at a glance, as Monarch puts it: what's left to budget, then income, expenses, saving
 * up and paying down, each planned against what's come in, gone out or moved so far (G4). What's
 * left is green while there's some, grey at nothing, and red once spending is over. On a phone it
 * folds away, and stays folded in this browser.
 */
function Summary({
  data,
  progress,
  open,
  onToggle,
}: {
  data: BudgetMonth & { view: CategoryLimitsMonth };
  progress: number | null;
  open: boolean;
  onToggle: () => void;
}) {
  const { totals } = data.view;
  const earned = moneyIn(data);
  const money = (minor: number) => (
    <Amount minor={minor} currency={data.currency} kind="balance" whole />
  );
  const kinds = new Map(data.goals.map((g) => [g.id, g.kind]));
  const goalsOf = (kind: 'save' | 'pay_down') => {
    const rows = data.view.goals.filter((r) => kinds.get(r.goalId) === kind);
    return rows.length
      ? {
          planned: rows.reduce((s, r) => s + r.budgetedMinor, 0),
          moved: rows.reduce((s, r) => s + r.movedMinor, 0),
        }
      : null;
  };
  const saving = goalsOf('save');
  const paying = goalsOf('pay_down');
  const toBudget = leftToBudget(data);
  const line = (
    label: string,
    planned: number,
    done: number,
    doneLabel: string,
    mark: number | null,
    spending = false,
  ) => {
    const left = planned - done;
    const used = planned > 0 ? Math.min(1, done / planned) : done > 0 ? 1 : 0;
    // Over is bad only for spending: more income, or more moved to a goal, is good.
    const over = spending && left < 0;
    return (
      <div className="space-y-2 bg-surface px-4 py-3">
        <p className="flex justify-between gap-3 text-sm">
          <span className="font-medium">{label}</span>
          <span className="text-muted">{money(planned)} planned</span>
        </p>
        <div
          className="relative h-1.5 rounded-full bg-surface-2"
          role="meter"
          aria-label={`${label}: ${Math.round(used * 100)}% of planned`}
          aria-valuenow={Math.round(used * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={clsx('h-full rounded-full', over ? 'bg-danger' : 'bg-accent')}
            style={{ width: `${used * 100}%` }}
          />
          {mark !== null ? (
            <span
              aria-hidden
              className="absolute -top-1 -bottom-1 w-0.5 bg-fg/40"
              style={{ left: `${mark * 100}%` }}
            />
          ) : null}
        </div>
        <p className="flex flex-wrap justify-between gap-x-3 text-sm">
          <span className="font-semibold">
            {money(done)} {doneLabel}
          </span>
          <span className="text-muted">
            <span
              className={clsx(
                'font-semibold',
                over ? 'text-danger' : left === 0 ? 'text-muted' : 'text-accent-text',
              )}
            >
              {money(Math.abs(left))}
            </span>{' '}
            {over ? 'over' : left < 0 ? (spending ? 'more' : 'ahead') : 'remaining'}
          </span>
        </p>
      </div>
    );
  };
  const lines = [
    line('Income', totals.incomeBudgetedMinor, earned, 'earned', null),
    line('Expenses', totals.budgetedMinor, totals.spentMinor, 'spent', progress, true),
    saving ? line('Save up', saving.planned, saving.moved, 'contributed', progress) : null,
    paying ? line('Pay down', paying.planned, paying.moved, 'paid down', progress) : null,
  ].filter((l) => l !== null);
  return (
    <section
      aria-label="Summary"
      className="overflow-hidden rounded-xl border border-border bg-surface"
    >
      <h2 className="sm:hidden">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={open ? 'budget-summary' : undefined}
          className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold"
        >
          <ChevronRight
            aria-hidden
            className={clsx('size-4 shrink-0 text-muted transition-transform', open && 'rotate-90')}
          />
          Summary
        </button>
      </h2>
      {totals.incomeBudgetedMinor > 0 ? (
        // On a phone it's in the bar that stays on top as you scroll.
        <p
          className={clsx(
            'hidden items-baseline gap-2 border-b border-border px-4 py-3 sm:flex',
            toBudget > 0 ? 'bg-accent-soft' : toBudget < 0 ? 'bg-danger-soft' : 'bg-surface-2',
          )}
        >
          <span
            className={clsx(
              'text-2xl font-semibold',
              toBudget > 0 ? 'text-accent-text' : toBudget < 0 ? 'text-danger' : 'text-muted',
            )}
          >
            {money(Math.abs(toBudget))}
          </span>
          <span className="text-sm font-medium text-muted">
            {toBudget < 0 ? 'over budget' : 'left to budget'}
          </span>
        </p>
      ) : null}
      <div
        id="budget-summary"
        className={clsx(
          'grid gap-px bg-border max-sm:border-t max-sm:border-border sm:grid-cols-2',
          lines.length > 2 ? 'lg:grid-cols-4' : null,
          !open && 'max-sm:hidden',
        )}
      >
        {lines}
      </div>
    </section>
  );
}

/** What's left to budget (Monarch's): income expected, less every limit and goal planned. */
function leftToBudget(data: BudgetMonth & { view: CategoryLimitsMonth }) {
  const { totals, goals } = data.view;
  return (
    totals.incomeBudgetedMinor -
    totals.budgetedMinor -
    goals.reduce((s, g) => s + g.budgetedMinor, 0)
  );
}

function Stat({
  label,
  note,
  noteTone,
  children,
}: {
  label: string;
  note?: string | undefined;
  noteTone?: 'danger' | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-surface px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <div className="text-lg font-semibold">{children}</div>
      {note ? (
        <p className={clsx('text-xs', noteTone === 'danger' ? 'text-danger' : 'text-muted')}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** A line across a chart at a fraction of its height, labelled just above. */
function ChartLine({
  at,
  label,
  className,
  align,
}: {
  at: number;
  label: string;
  className: string;
  align: 'left' | 'right';
}) {
  return (
    <div
      aria-hidden
      className={clsx('pointer-events-none absolute inset-x-0 z-10 border-t', className)}
      style={{ bottom: `${at * 100}%` }}
    >
      <span
        className={clsx(
          'absolute bottom-0.5 rounded bg-surface/80 px-1 text-[0.7rem] leading-tight text-muted',
          align === 'left' ? 'left-0' : 'right-0',
        )}
      >
        {label}
      </span>
    </div>
  );
}

/**
 * One category: its name and bar (with a mark for how far through the month it is) open its
 * transactions; its budget is typed in beside them. Without a budget, it shows what was spent.
 */
function LimitRow({
  name,
  icon,
  row,
  spentMinor,
  currency,
  progress,
  amount,
  onOpen,
  fromGoals,
}: {
  name: string;
  icon: string | null;
  row: CategoryLimitRow | undefined;
  spentMinor: number;
  currency: string;
  progress: number | null;
  amount: React.ReactNode;
  onOpen: () => void;
  /** Paid from goals this month (G6): shown here, counted against nothing. */
  fromGoals?: BudgetMonth['fromGoals'];
}) {
  const available = row ? row.budgetedMinor + row.rolledInMinor : 0;
  const used = available > 0 ? Math.min(1, spentMinor / available) : spentMinor > 0 ? 1 : 0;
  const over = row ? row.leftMinor < 0 : false;
  const left = row ? (
    over ? (
      <>
        <span className="sm:hidden">
          <Amount minor={row.leftMinor} currency={currency} kind="balance" whole />
        </span>
        <span className="hidden sm:inline">
          <Amount minor={-row.leftMinor} currency={currency} kind="balance" whole /> over
        </span>
      </>
    ) : (
      <Amount minor={row.leftMinor} currency={currency} kind="balance" whole />
    )
  ) : (
    <span className="font-normal text-muted">—</span>
  );
  const meter = (className: string) =>
    row ? (
      <div
        className={clsx('relative h-1.5 rounded-full bg-surface-2', className)}
        role="meter"
        aria-label={`${name}: ${Math.round(used * 100)}% used`}
        aria-valuenow={Math.round(used * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={clsx('h-full rounded-full', over ? 'bg-danger' : 'bg-accent')}
          style={{ width: `${used * 100}%` }}
        />
        {progress !== null ? (
          <span
            aria-hidden
            className="absolute -top-1 -bottom-1 w-0.5 bg-fg/40"
            style={{ left: `${progress * 100}%` }}
          />
        ) : null}
      </div>
    ) : null;
  return (
    // The whole row opens the drawer, like the name does, except the amount you type into. The
    // name stays the button, for the keyboard.
    <div
      className={clsx(
        'grid cursor-pointer items-center gap-x-3 px-4 py-2 hover:bg-surface-2',
        COLUMNS,
      )}
      onClick={(e) => {
        if (!(e.target as Element).closest('input, button, a')) onOpen();
      }}
    >
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 py-1 text-left"
        aria-label={`${name}: its transactions and history`}
      >
        <p className="line-clamp-2 text-sm font-medium sm:truncate">
          <CategoryName c={{ name, icon }} />
          {row?.rollover ? <Badge className="ml-2">Rollover</Badge> : null}
        </p>
        {row && row.rolledInMinor !== 0 ? (
          <p className="text-xs text-muted">
            <Amount minor={row.rolledInMinor} currency={currency} kind="flow" /> rolled over from
            last month
          </p>
        ) : null}
        {fromGoals?.map((g) => (
          <p key={g.goalId} className="text-xs text-muted">
            <Amount minor={g.amountMinor} currency={currency} kind="balance" /> from {g.goalName},
            not counted
          </p>
        ))}
        {row ? (
          meter('mt-1.5 hidden max-w-md sm:block')
        ) : (
          <p className="text-xs text-muted">
            No budget
            {spentMinor ? (
              <>
                {' · '}
                <Amount minor={spentMinor} currency={currency} kind="balance" /> spent
              </>
            ) : null}
          </p>
        )}
      </button>
      <div className="text-right">{amount}</div>
      <span className="hidden text-right text-sm sm:block">
        <Amount minor={spentMinor} currency={currency} kind="balance" whole />
      </span>
      <span className="text-right text-sm font-semibold">
        {/* On a phone, a pill: green while there's some left, red once it's over. */}
        <span
          className={clsx(
            'max-sm:inline-block max-sm:rounded-full max-sm:px-2 max-sm:py-0.5',
            over
              ? 'text-danger max-sm:bg-danger-soft'
              : row && row.leftMinor > 0
                ? 'max-sm:bg-accent-soft max-sm:text-accent-text'
                : 'max-sm:text-muted',
          )}
        >
          {left}
        </span>
      </span>
      {/* On a phone, the bar runs the width of the row, under it all. */}
      {meter('col-span-full mt-1 mb-1 sm:hidden')}
    </div>
  );
}

/** A category's amount for this month, under flex (its limits are typed into their rows). */
function LimitDialog({
  householdId,
  month,
  categoryId,
  row,
  name,
  onClose,
}: {
  householdId: string;
  month: BudgetMonth;
  categoryId: string;
  row: CategoryLimitRow | undefined;
  name: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState<number | null>(row?.budgetedMinor ?? null);
  const [future, setFuture] = useState(true);
  const save = useMutation({
    mutationFn: () =>
      api(
        'PUT',
        `${base(householdId)}/budgets/${month.budget.id}/months/${month.month}/amounts/${categoryId}`,
        { body: { amountMinor: amount ?? 0, applyTo: future ? 'future' : 'month' } },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', month.budget.id],
      });
      toast(`${name} saved.`);
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  return (
    <Dialog title={name} isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <AmountInput
          label={`Limit for ${monthName(month.month)}`}
          currency={month.currency}
          value={amount}
          onChange={setAmount}
        />
        <Checkbox isSelected={future} onChange={setFuture}>
          Apply to all future months
        </Checkbox>
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isPending={save.isPending} onPress={() => save.mutate()}>
            Save
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// ── A category up close (§4) ─────────────────────────────────────────────────────────────────

/** The transactions behind a category's figure this month, and its last six months. */
function CategoryDrawer({
  householdId,
  month,
  categoryId,
  row,
  income,
  name,
  onEdit,
  canRollover,
  onClose,
}: {
  householdId: string;
  month: BudgetMonth;
  categoryId: string;
  row: CategoryLimitRow | undefined;
  /** An income category: what's expected, and what came in. No rollover, no history of spending. */
  income?: IncomeRow | undefined;
  name: string;
  /** Flex: its amounts aren't in the rows, so they're changed here. */
  onEdit: (() => void) | undefined;
  /** Category limits: the amount is typed in, and rollover switched, right here. */
  canRollover: boolean;
  onClose: () => void;
}) {
  const scope = month.budget.scope;
  const queryClient = useQueryClient();
  // As in Monarch: a change counts for the months after this one too, unless unticked.
  const [future, setFuture] = useState(true);
  const applyTo = future ? 'future' : 'month';
  const excluded = month.excluded.includes(categoryId);
  const leaveOut = useMutation({
    mutationFn: (out: boolean) =>
      api('PUT', `${base(householdId)}/budgets/${month.budget.id}/categories/${categoryId}`, {
        body: { excluded: out },
      }),
    onSuccess: async (_r, out) => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', month.budget.id],
      });
      toast(out ? `${name} is left out of this budget.` : `${name} is back in this budget.`);
      if (out) onClose();
    },
    onError: (e) => toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' }),
  });
  const rollover = useMutation({
    mutationFn: (on: boolean) =>
      api('PUT', `${base(householdId)}/budgets/${month.budget.id}/categories/${categoryId}`, {
        body: { rollover: on },
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', month.budget.id],
      }),
    onError: (e) => toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' }),
  });
  const history = useQuery({
    queryKey: [
      'households',
      householdId,
      'budgets',
      month.budget.id,
      'history',
      categoryId,
      month.month,
    ],
    queryFn: async () =>
      (
        await api<{ data: BudgetCategoryHistory }>(
          'GET',
          `${base(householdId)}/budgets/${month.budget.id}/categories/${categoryId}/history?to=${month.month}`,
        )
      ).data,
  });
  // The month's own days, from the household's start day (#71).
  const from = month.from;
  const lastDay = month.periodEnd;
  const txns = useQuery({
    queryKey: ['households', householdId, 'transactions', 'budget', scope, categoryId, month.month],
    queryFn: async () => {
      const params = new URLSearchParams({
        lens: scope === 'mine' ? 'me' : 'shared',
        categories: categoryId,
        from,
        to: lastDay,
        includeExcluded: 'false',
        limit: '100',
      });
      return (
        await api<{ data: Transaction[] }>('GET', `${base(householdId)}/transactions?${params}`)
      ).data.filter((t) => !t.hasSplits);
    },
  });
  const { currency } = month;
  const months = history.data?.months ?? [];
  const average = history.data?.averageSpentMinor ?? null;
  // Lines across the bars for context: what's budgeted this month, and the average spent.
  const budgetLine = row ? row.budgetedMinor + row.rolledInMinor : null;
  const peak = Math.max(
    1,
    average ?? 0,
    budgetLine ?? 0,
    ...months.map((m) => Math.max(m.spentMinor, m.budgetedMinor ?? 0)),
  );

  return (
    <Dialog title={name} variant="drawer" isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <div className="space-y-5">
        <p className="text-sm text-muted">{monthName(month.month)}</p>
        {income ? (
          <div className="grid grid-cols-2 gap-px sm:grid-cols-3 [&>:first-child]:col-span-2 sm:[&>:first-child]:col-span-1 overflow-hidden rounded-xl border border-border bg-border">
            <Stat label="Expected">
              {month.canEdit ? (
                <BudgetAmount
                  key={income.budgetedMinor}
                  householdId={householdId}
                  data={month}
                  categoryId={categoryId}
                  name={name}
                  value={income.budgetedMinor}
                  applyTo={applyTo}
                />
              ) : (
                <Amount minor={income.budgetedMinor} currency={currency} kind="balance" />
              )}
            </Stat>
            <Stat label="Received">
              <Amount minor={income.receivedMinor} currency={currency} kind="balance" />
            </Stat>
            <Stat
              label={
                income.receivedMinor > income.budgetedMinor ? 'More than expected' : 'Still to come'
              }
            >
              <Amount
                minor={Math.abs(income.budgetedMinor - income.receivedMinor)}
                currency={currency}
                kind="balance"
              />
            </Stat>
          </div>
        ) : row ? (
          <div className="grid grid-cols-2 gap-px sm:grid-cols-3 [&>:first-child]:col-span-2 sm:[&>:first-child]:col-span-1 overflow-hidden rounded-xl border border-border bg-border">
            {canRollover ? (
              // Typed in as in its row; what rolled over is beside it, not in it.
              <Stat
                label="Budgeted"
                note={
                  row.rolledInMinor
                    ? `${row.rolledInMinor > 0 ? '+' : '−'}${formatMinor(Math.abs(row.rolledInMinor), currency)} rolled over`
                    : undefined
                }
              >
                <BudgetAmount
                  key={row.budgetedMinor}
                  householdId={householdId}
                  data={month}
                  categoryId={categoryId}
                  name={name}
                  value={row.budgetedMinor}
                  applyTo={applyTo}
                />
              </Stat>
            ) : (
              <Stat label="Budgeted" note={row.rolledInMinor ? 'with last month’s' : undefined}>
                <Amount
                  minor={row.budgetedMinor + row.rolledInMinor}
                  currency={currency}
                  kind="balance"
                />
              </Stat>
            )}
            <Stat label="Spent">
              <Amount minor={row.spentMinor} currency={currency} kind="balance" />
            </Stat>
            <Stat
              label={row.leftMinor < 0 ? 'Over' : 'Left'}
              noteTone={row.leftMinor < 0 ? 'danger' : undefined}
            >
              <Amount minor={Math.abs(row.leftMinor)} currency={currency} kind="balance" />
            </Stat>
          </div>
        ) : month.canEdit && month.view.strategy === 'category' ? (
          <div className="max-w-48 space-y-1">
            <p className="text-xs text-muted">Budget for {monthName(month.month)}</p>
            <BudgetAmount
              householdId={householdId}
              data={month}
              categoryId={categoryId}
              name={name}
              value={0}
              applyTo={applyTo}
            />
          </div>
        ) : (
          <p className="text-sm">No limit set for {name} this month.</p>
        )}
        {month.canEdit && month.view.strategy === 'category' && (canRollover || !row || income) ? (
          <Checkbox isSelected={future} onChange={setFuture}>
            Apply to all future months
          </Checkbox>
        ) : null}
        {canRollover && row && !income ? (
          <div className="space-y-1">
            <Switch
              isSelected={rollover.isPending ? rollover.variables : row.rollover}
              isDisabled={rollover.isPending}
              onChange={(on) => rollover.mutate(on)}
            >
              Roll over what’s left
            </Switch>
            <p className="text-xs text-muted">
              What’s left at the end of each month, or what’s overspent, moves to the next month’s{' '}
              {name}.
            </p>
          </div>
        ) : null}
        {onEdit ? (
          <Button variant="secondary" onPress={onEdit}>
            {row ? 'Change amount' : 'Set an amount'}
          </Button>
        ) : null}
        {month.canEdit && !income ? (
          <div className="space-y-1">
            <Switch
              isSelected={leaveOut.isPending ? leaveOut.variables : excluded}
              isDisabled={leaveOut.isPending}
              onChange={(out) => leaveOut.mutate(out)}
            >
              Don’t budget {name}
            </Switch>
            <p className="text-xs text-muted">
              Left out of this budget: no limit, and its spending isn’t in the totals. It still
              counts in reports.
            </p>
          </div>
        ) : null}

        {income ? null : (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Last 6 months</h3>
            {history.isPending ? (
              <Skeleton className="h-24" />
            ) : (
              <>
                <div
                  className="relative mt-4 grid h-24 grid-cols-6 items-end gap-2"
                  role="img"
                  aria-label={[
                    ...months.map(
                      (m) => `${monthName(m.month)}: spent ${formatMinor(m.spentMinor, currency)}`,
                    ),
                    ...(budgetLine !== null
                      ? [`budgeted this month ${formatMinor(budgetLine, currency)}`]
                      : []),
                    ...(average !== null ? [`average ${formatMinor(average, currency)}`] : []),
                  ].join('; ')}
                >
                  {budgetLine !== null && budgetLine > 0 ? (
                    <ChartLine
                      at={budgetLine / peak}
                      label={`Budget ${formatMinor(budgetLine, currency)}`}
                      className="border-solid border-fg/40"
                      align="left"
                    />
                  ) : null}
                  {average !== null ? (
                    <ChartLine
                      at={average / peak}
                      label={`Avg ${formatMinor(average, currency)}`}
                      className="border-dashed border-fg/60"
                      align="right"
                    />
                  ) : null}
                  {months.map((m) => (
                    <div key={m.month} className="flex h-full items-end justify-center gap-0.5">
                      {m.budgetedMinor !== null ? (
                        <span
                          className="w-2.5 rounded-t bg-border"
                          style={{ height: `${(m.budgetedMinor / peak) * 100}%` }}
                        />
                      ) : null}
                      <span
                        className={clsx(
                          'w-2.5 rounded-t',
                          m.budgetedMinor !== null && m.spentMinor > m.budgetedMinor
                            ? 'bg-danger'
                            : 'bg-accent',
                        )}
                        style={{ height: `${(m.spentMinor / peak) * 100}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-6 gap-2 text-center text-xs text-muted">
                  {months.map((m) => (
                    <span key={m.month}>
                      {new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString(undefined, {
                        month: 'short',
                        timeZone: 'UTC',
                      })}
                    </span>
                  ))}
                </div>
                {history.data?.averageSpentMinor != null ? (
                  <p className="text-xs text-muted">
                    Average spent:{' '}
                    <Amount
                      minor={history.data.averageSpentMinor}
                      currency={currency}
                      kind="balance"
                    />{' '}
                    a month
                  </p>
                ) : null}
              </>
            )}
          </section>
        )}

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">
            This month
            {txns.data
              ? ` · ${txns.data.length} ${txns.data.length === 1 ? 'transaction' : 'transactions'}`
              : ''}
          </h3>
          {txns.isPending ? (
            <Skeleton className="h-32" />
          ) : txns.data?.length ? (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {txns.data.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span className="w-14 shrink-0 text-xs text-muted">
                    {new Date(`${t.date}T00:00:00Z`).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      timeZone: 'UTC',
                    })}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t.displayName}</span>
                  <Amount minor={t.amountMinor} currency={t.currency} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Nothing yet.</p>
          )}
          <p className="text-xs text-muted">
            {scope === 'mine'
              ? 'Counted here because they’re for you alone.'
              : 'Counted here because they’re for more than one of you.'}{' '}
            <Link
              to={`/h/${householdId}/transactions`}
              search={{
                category: categoryId,
                range: 'custom',
                from,
                to: lastDay,
              }}
              className="text-accent-text underline"
            >
              Open in Transactions
            </Link>
          </p>
        </section>
      </div>
    </Dialog>
  );
}

// ── "Counts in", on a transaction (D22) ──────────────────────────────────────────────────────

/**
 * Which budget, and which of its categories, a transaction counts in, and why: its attribution
 * decides (D1), so the drawer says it plainly rather than leave it invisible.
 */
/**
 * Purchases paid from goals this month (goals and budgets G6, #139): they show in their category,
 * marked with the goal, and count against nothing: not a limit, flex, Ready to assign or a bucket.
 */
function FromGoals({ data, groups }: { data: BudgetMonth; groups: CategoryGroup[] }) {
  if (data.fromGoals.length === 0) return null;
  return (
    <section aria-labelledby="from-goals" className="mt-6 rounded-xl border border-border p-4">
      <h2 id="from-goals" className="text-sm font-medium">
        Paid from goals
      </h2>
      <p className="text-xs text-muted">
        In their categories, but not counted: the goals’ savings paid for them.
      </p>
      <ul className="mt-2 divide-y divide-border">
        {data.fromGoals.map((g) => (
          <li key={`${g.categoryId}:${g.goalId}`} className="flex justify-between gap-3 py-1.5">
            <span className="min-w-0 truncate text-sm">
              {categoryName(groups, g.categoryId)}
              <span className="text-muted"> · from {g.goalName}</span>
            </span>
            <Amount minor={g.amountMinor} currency={data.currency} kind="balance" />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function CountsIn({ householdId, t }: { householdId: string; t: Transaction }) {
  const household = useQuery(householdQuery(householdId)).data;
  const budgets = useQuery(budgetsQuery(householdId)).data ?? [];
  const groups = useQuery(categoriesQuery(householdId)).data ?? [];
  const ids = t.attribution.map((a) => a.memberId);
  const me = household?.you.memberId;
  const scope = ids.length >= 2 ? 'household' : ids[0] === me ? 'mine' : null;
  const budget = budgets.find((b) => b.scope === scope);
  // The budget month it counts in (#71), from the household's start day.
  const month = budgetMonthOf(t.date, household?.budgetMonthStartDay ?? 1);
  const kind = groups.find((g) => g.categories.some((c) => c.id === t.categoryId))?.kind;
  const counted =
    !!budget && !t.hasSplits && !t.excluded && kind !== 'transfer' && month >= budget.startsMonth;
  const view = useQuery({
    ...budgetMonthQuery(householdId, budget?.id ?? '', month),
    enabled: counted && kind !== 'income',
  });
  if (!budget || t.hasSplits || kind === 'transfer') return null;

  const label = budgets.length > 1 ? (budget.scope === 'mine' ? 'Mine' : 'Ours') : 'Your budget';
  const name = t.categoryId ? categoryName(groups, t.categoryId) : 'Uncategorized';
  const why =
    budgets.length > 1
      ? budget.scope === 'mine'
        ? 'It’s for you alone, so it counts in your own budget, wherever it was paid from.'
        : 'It’s for more than one of you, so it counts in the shared budget, not your own.'
      : null;
  const v = view.data?.view;
  const row =
    v?.strategy === 'category'
      ? v.rows.find((r) => r.categoryId === t.categoryId)
      : v?.strategy === 'flex'
        ? (() => {
            const fixed = v.fixed.find((r) => r.categoryId === t.categoryId);
            if (fixed) return { ...fixed, rolledInMinor: 0 };
            if (v.flexible.categories.some((c) => c.categoryId === t.categoryId)) {
              return {
                budgetedMinor: v.flexible.budgetedMinor,
                spentMinor: v.flexible.spentMinor,
                rolledInMinor: 0,
              };
            }
            return undefined;
          })()
        : undefined;
  return (
    <section className="space-y-1 rounded-xl border border-border p-3">
      <h3 className="text-xs text-muted">Counts in</h3>
      {t.excluded ? (
        <p className="text-sm">Nowhere: it’s excluded from budgets and reports.</p>
      ) : month < budget.startsMonth ? (
        <p className="text-sm">
          Nothing yet: the budget starts in {monthName(budget.startsMonth)}.
        </p>
      ) : kind === 'income' ? (
        <p className="text-sm">
          <span className="font-medium">{label}</span> · money in for {monthName(month)}
        </p>
      ) : (
        <p className="text-sm">
          <span className="font-medium">{label}</span> · {name}
          {v?.strategy === 'flex' &&
          v.flexible.categories.some((c) => c.categoryId === t.categoryId)
            ? ' (flexible spending)'
            : ''}
          {t.goalSpend ? ` · from ${t.goalSpend.goalName}` : ''}
          {row && view.data ? (
            <>
              {' · '}
              <Amount minor={row.spentMinor} currency={view.data.currency} kind="balance" /> of{' '}
              <Amount
                minor={row.budgetedMinor + row.rolledInMinor}
                currency={view.data.currency}
                kind="balance"
              />{' '}
              in {monthName(month)}
            </>
          ) : view.data ? (
            ' · no limit set'
          ) : null}
        </p>
      )}
      {why ? <p className="text-xs text-muted">{why}</p> : null}
      <Link
        to={`/h/${householdId}/budget`}
        search={{ month, scope: budget.scope }}
        className="text-xs text-accent-text underline"
      >
        See the budget
      </Link>
    </section>
  );
}

// ── Flex (§3.4) ──────────────────────────────────────────────────────────────────────────────

const STRATEGY_NAMES = {
  category: 'Category limits',
  flex: 'Flex',
  zero_based: 'Zero-based',
  percentage: '50/30/20',
} as const;
type StrategyName = keyof typeof STRATEGY_NAMES;
/** What "Change how you budget" offers, in this order. */
const SWITCHABLE: StrategyName[] = ['category', 'flex', 'zero_based', 'percentage'];
const STRATEGY_DESCRIPTIONS: Record<StrategyName, string> = {
  category: 'Each category gets a limit of its own.',
  flex: 'Fixed costs one by one, saving up for non-monthly ones, and one number for the rest.',
  zero_based:
    'Every dollar that comes in gets a job. What a category doesn’t spend stays in it, and overspending is covered from another.',
  percentage:
    'Income split into buckets by percentage: needs, wants and savings, or your own. No limits per category.',
};

function FlexBody({
  data,
  groups,
  householdId,
  onOpen,
  onYearly,
  onFlexible,
}: {
  data: BudgetMonth & { view: FlexMonth };
  groups: CategoryGroup[];
  householdId: string;
  onOpen: (e: { categoryId: string; row?: CategoryLimitRow }) => void;
  onYearly: ((e: { categoryId: string; yearlyMinor: number | null }) => void) | undefined;
  onFlexible: (() => void) | undefined;
}) {
  const { view, currency } = data;
  const progress = monthProgress(data);
  const money = (minor: number, className?: string) => (
    <Amount minor={minor} currency={currency} kind="balance" className={className} />
  );
  const f = view.flexible;
  const used =
    f.budgetedMinor > 0 ? Math.min(1, f.spentMinor / f.budgetedMinor) : f.spentMinor > 0 ? 1 : 0;
  const asRow = (r: FlexMonth['fixed'][number]): CategoryLimitRow => ({
    ...r,
    rolledInMinor: 0,
    rollover: false,
  });
  return (
    <>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4">
        <MoneyIn data={data} />
        <Stat label="Fixed" note={`of ${formatMinor(view.totals.fixedBudgetedMinor, currency)}`}>
          {money(view.totals.fixedSpentMinor)}
        </Stat>
        <Stat label="Set aside" note="for non-monthly costs">
          {money(view.totals.setAsideMinor)}
        </Stat>
        <Stat
          label="Flexible left"
          noteTone={f.leftMinor < 0 ? 'danger' : undefined}
          note={f.leftMinor < 0 ? 'over' : undefined}
        >
          {money(Math.abs(f.leftMinor))}
        </Stat>
      </div>

      <Card className="space-y-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="mr-auto">
            <h2 className="font-semibold">Flexible spending</h2>
            <p className="text-sm text-muted">
              One number for everything that isn’t fixed or non-monthly.
            </p>
          </div>
          <p className="text-right">
            <span className="text-lg font-semibold">{money(f.spentMinor)}</span>{' '}
            <span className="text-sm text-muted">of {formatMinor(f.budgetedMinor, currency)}</span>
          </p>
          {onFlexible ? (
            <Button variant="secondary" size="sm" onPress={onFlexible}>
              Change
            </Button>
          ) : null}
        </div>
        <div
          className="relative h-2 rounded-full bg-surface-2"
          role="meter"
          aria-label={`Flexible spending: ${Math.round(used * 100)}% used`}
          aria-valuenow={Math.round(used * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={clsx('h-full rounded-full', f.leftMinor < 0 ? 'bg-danger' : 'bg-accent')}
            style={{ width: `${used * 100}%` }}
          />
          {progress !== null ? (
            <span
              aria-hidden
              className="absolute -top-1 -bottom-1 w-0.5 bg-fg/40"
              style={{ left: `${progress * 100}%` }}
            />
          ) : null}
        </div>
        {f.categories.length ? (
          <ul className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2 md:grid-cols-3">
            {f.categories.map((c) => (
              <li key={c.categoryId}>
                <button
                  type="button"
                  className="flex w-full justify-between gap-2 rounded px-1 hover:bg-surface-2"
                  onClick={() => onOpen({ categoryId: c.categoryId })}
                >
                  <span className="truncate text-muted">{categoryName(groups, c.categoryId)}</span>
                  {money(c.spentMinor)}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="overflow-hidden rounded-xl border border-border bg-surface">
          <h3 className="border-b border-border px-4 py-2 font-semibold">Fixed</h3>
          {view.fixed.length ? (
            <ul className="divide-y divide-border">
              {view.fixed.map((r) => (
                <li key={r.categoryId}>
                  <button
                    type="button"
                    onClick={() => onOpen({ categoryId: r.categoryId, row: asRow(r) })}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {categoryName(groups, r.categoryId)}
                      {r.budgetedMinor > 0 && r.spentMinor >= r.budgetedMinor ? (
                        <Badge tone="positive" className="ml-2">
                          Paid
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-muted">{money(r.budgetedMinor)}</span>
                    <span className={clsx('w-24 text-right', r.leftMinor < 0 && 'text-danger')}>
                      {money(r.spentMinor)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-sm text-muted">No fixed costs this month.</p>
          )}
        </section>
        <section className="overflow-hidden rounded-xl border border-border bg-surface">
          <h3 className="border-b border-border px-4 py-2 font-semibold">Non-monthly</h3>
          {view.nonMonthly.length ? (
            <ul className="divide-y divide-border">
              {view.nonMonthly.map((r) => (
                <li key={r.categoryId}>
                  <button
                    type="button"
                    disabled={!onYearly}
                    onClick={() =>
                      onYearly?.({ categoryId: r.categoryId, yearlyMinor: r.yearlyMinor })
                    }
                    className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm enabled:hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{categoryName(groups, r.categoryId)}</span>
                      <span className="text-xs text-muted">
                        {r.yearlyMinor === null
                          ? 'No yearly amount set'
                          : `${formatMinor(r.yearlyMinor, currency)} a year · ${formatMinor(r.setAsideMinor, currency)} a month`}
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="block text-xs text-muted">Saved</span>
                      {money(r.savedMinor)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-sm text-muted">
              Travel, gifts and other costs that come once or twice a year show here.
            </p>
          )}
        </section>
      </div>

      <GoalLines householdId={householdId} data={data} rows={view.goals} standalone />
    </>
  );
}

/**
 * Money in (D2): for the shared budget, its income and what members moved into joint accounts;
 * for yours, your income, with what you moved into joint accounts going to Ours.
 */
/** What came in this month; in the household's budget, with what members put in. */
// ── Zero-based (§3.2, #100) ──────────────────────────────────────────────────────────────────

/** Where Move money starts: Cover fills in the overspent category and how much it's short. */
interface MoveStart {
  toCategoryId?: string;
  amountMinor?: number;
}

/**
 * A zero-based month: Ready to assign on top, then each group's envelopes with what's assigned,
 * spent, and available. Every envelope rolls over; an overspent one is covered from another (D9).
 * A month assigns afresh (D8), so a new one offers last month's amounts in one click.
 */
function ZeroBasedBody({
  data,
  groups,
  householdId,
  showAll,
  onShowAll: setShowAll,
  onOpen,
  onMove,
}: {
  data: BudgetMonth & { view: ZeroBasedMonth };
  groups: CategoryGroup[];
  householdId: string;
  showAll: boolean;
  onShowAll: (show: boolean) => void;
  onOpen: (e: { categoryId: string; row?: CategoryLimitRow }) => void;
  onMove: (start: MoveStart) => void;
}) {
  const { view, currency, month } = data;
  const queryClient = useQueryClient();
  const [collapsed, toggle] = useCollapsed();
  const rows = new Map(view.rows.map((r) => [r.categoryId, r]));
  const excluded = new Set(data.excluded);
  const fmt = (minor: number) => formatMinor(minor, currency);
  const money = (minor: number, className?: string) => (
    <Amount minor={minor} currency={currency} kind="balance" className={className} />
  );
  const like = useMutation({
    mutationFn: () =>
      api(
        'POST',
        `${base(householdId)}/budgets/${data.budget.id}/months/${month}/assign-like-last-month`,
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', data.budget.id],
      }),
    onError: (e) => toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' }),
  });

  const { readyMinor, cameInMinor, carriedMinor, overspentMinor, assignedMinor } = view.ready;
  const shared = data.budget.scope === 'household';
  const parts = [
    `${fmt(cameInMinor)} came in this month${
      view.contributionsMinor
        ? shared
          ? ` (${fmt(view.contributionsMinor)} of it contributions)`
          : ` (after ${fmt(view.contributionsMinor)} to Ours)`
        : ''
    }`,
    carriedMinor > 0 ? `${fmt(carriedMinor)} left from last month` : null,
    carriedMinor < 0 ? `${fmt(-carriedMinor)} assigned ahead last month` : null,
    overspentMinor > 0 ? `${fmt(overspentMinor)} overspent last month` : null,
    `${fmt(assignedMinor)} assigned`,
  ].filter((p) => p !== null);

  const spending = groups
    .filter((g) => g.kind !== 'income' && g.kind !== 'transfer')
    .map((g) => ({
      group: g,
      categories: g.categories.filter(
        (c) => !excluded.has(c.id) && (rows.has(c.id) || (showAll && !c.archived)),
      ),
    }))
    .filter((g) => g.categories.length > 0);

  return (
    <>
      <section
        aria-label="Ready to assign"
        className={clsx(
          'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-4',
          readyMinor < 0
            ? 'border-danger bg-danger-soft'
            : readyMinor > 0
              ? 'border-accent bg-accent-soft'
              : 'border-border bg-surface',
        )}
      >
        <div className="min-w-0">
          <p
            className={clsx(
              'text-2xl font-semibold',
              readyMinor < 0 ? 'text-danger' : readyMinor > 0 && 'text-accent-text',
            )}
          >
            {money(Math.abs(readyMinor))}{' '}
            <span className="text-base font-medium">
              {readyMinor < 0 ? 'assigned more than you have' : 'ready to assign'}
            </span>
          </p>
          <p className="text-sm text-muted">{parts.join(' · ')}</p>
        </div>
        {data.canEdit && !view.assigned && view.lastAssigned ? (
          <Button isPending={like.isPending} onPress={() => like.mutate()}>
            Assign like {monthName(view.lastAssigned.month)} ({fmt(view.lastAssigned.assignedMinor)}
            )
          </Button>
        ) : null}
      </section>

      {view.totals.overCount ? (
        <Alert tone="warning">
          {view.totals.overCount} {view.totals.overCount === 1 ? 'category is' : 'categories are'}{' '}
          overspent by {fmt(view.totals.overspentMinor)}. Cover{' '}
          {view.totals.overCount === 1 ? 'it' : 'them'} by moving money from another category. Left
          uncovered, it comes out of {monthName(addMonths(month, 1))}’s ready to assign.
        </Alert>
      ) : null}

      {data.canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button variant="secondary" size="sm" onPress={() => onMove({})}>
            Move money
          </Button>
          <Switch isSelected={showAll} onChange={setShowAll}>
            Show every category
          </Switch>
        </div>
      ) : null}

      <div className="rounded-xl border border-border bg-surface max-sm:space-y-3 max-sm:border-0 max-sm:bg-transparent sm:overflow-hidden">
        <div
          className={clsx(
            'grid gap-3 border-b border-border px-4 py-2 text-xs font-semibold text-muted max-sm:border-0 max-sm:pb-0',
            COLUMNS,
          )}
        >
          <span className="max-sm:text-base max-sm:text-fg">Category</span>
          <span className="self-end text-right">Assigned</span>
          <span className="hidden text-right sm:block">Spent</span>
          <span className="self-end text-right">Available</span>
        </div>
        {spending.length === 0 ? (
          <p className={clsx('px-4 py-6 text-sm text-muted', PHONE_CARD)}>
            Nothing’s assigned in {monthName(month)} yet.
            {data.canEdit ? ' Show every category to give each one a job.' : ''}
          </p>
        ) : null}
        {spending.map(({ group, categories }) => {
          const here = categories.map((c) => rows.get(c.id)).filter((r) => r !== undefined);
          const total = (f: (r: CategoryLimitRow) => number) => here.reduce((s, r) => s + f(r), 0);
          const left = total((r) => r.leftMinor);
          const open = !collapsed.has(group.id);
          return (
            <section key={group.id} className={PHONE_CARD}>
              <GroupHeader
                id={`budget-group-${group.id}`}
                name={group.name}
                className={open ? 'border-b' : 'border-b max-sm:border-b-0'}
                open={open}
                onToggle={() => toggle(group.id)}
              >
                <span className="text-right">{money(total((r) => r.budgetedMinor))}</span>
                <span className="hidden text-right sm:block">
                  {money(total((r) => r.spentMinor))}
                </span>
                <span className={clsx('text-right', left < 0 && 'text-danger')}>{money(left)}</span>
              </GroupHeader>
              {open ? (
                <ul
                  id={`budget-group-${group.id}`}
                  className="divide-y divide-border border-b border-border max-sm:border-b-0"
                >
                  {categories.map((c) => {
                    const r = rows.get(c.id);
                    const available = r?.leftMinor ?? 0;
                    const cover = data.canEdit && available < 0;
                    return (
                      <li key={c.id} className={clsx('grid items-center gap-3 px-4 py-2', COLUMNS)}>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onOpen({ categoryId: c.id, row: r })}
                            className="block w-full min-w-0 py-1 text-left"
                            aria-label={`${c.name}: its transactions and history`}
                          >
                            <span className="block truncate text-sm font-medium">
                              <CategoryName c={c} />
                            </span>
                            <span className="block text-xs text-muted sm:hidden">
                              {fmt(r?.spentMinor ?? 0)} spent
                              {r?.rolledInMinor ? ` · ${fmt(r.rolledInMinor)} carried` : ''}
                            </span>
                          </button>
                          {cover ? (
                            <button
                              type="button"
                              className="text-xs font-medium text-accent-text underline sm:hidden"
                              onClick={() =>
                                onMove({ toCategoryId: c.id, amountMinor: -available })
                              }
                            >
                              Cover {fmt(-available)}
                            </button>
                          ) : null}
                        </div>
                        {data.canEdit ? (
                          <BudgetAmount
                            key={`${c.id}:${r?.budgetedMinor ?? 0}`}
                            householdId={householdId}
                            data={data}
                            categoryId={c.id}
                            name={c.name}
                            value={r?.budgetedMinor ?? 0}
                            applyTo="month"
                          />
                        ) : (
                          money(r?.budgetedMinor ?? 0, 'text-right text-sm')
                        )}
                        <span className="hidden text-right text-sm sm:block">
                          {money(r?.spentMinor ?? 0)}
                        </span>
                        <span className="flex items-center justify-end gap-2 text-sm">
                          {cover ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="max-sm:hidden"
                              onPress={() =>
                                onMove({ toCategoryId: c.id, amountMinor: -available })
                              }
                            >
                              Cover
                            </Button>
                          ) : null}
                          {money(
                            available,
                            available < 0
                              ? 'font-medium text-danger'
                              : available === 0
                                ? 'text-muted'
                                : undefined,
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>
          );
        })}
        <GoalLines
          householdId={householdId}
          data={data}
          // What reached the goal is `sent`; `moved` is Move money's.
          rows={view.goals.map((g) => ({ ...g, movedMinor: g.sentMinor }))}
        />
      </div>
    </>
  );
}

/**
 * Move money between two lines this month, or Cover an overspent one (D9). A line is a category,
 * or a goal's money still to move (goals and budgets §7), never what it already has. Cover
 * suggests the line with the most available; Ready to assign doesn't change.
 */
function MoveDialog({
  householdId,
  data,
  groups,
  start,
  onClose,
}: {
  householdId: string;
  data: BudgetMonth & { view: ZeroBasedMonth };
  groups: CategoryGroup[];
  start: MoveStart;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const excluded = new Set(data.excluded);
  // Lines by key: a category's id, or `goal:` and a goal's.
  const goalKey = (id: string) => `goal:${id}`;
  const goalOf = (key: string) => (key.startsWith('goal:') ? key.slice(5) : null);
  const goalNames = new Map(data.goals.map((g) => [g.id, g.name]));
  const name = (key: string) => {
    const goal = goalOf(key);
    return goal ? (goalNames.get(goal) ?? 'Goal') : categoryName(groups, key);
  };
  const fmt = (minor: number) => formatMinor(minor, data.currency);
  const cover = start.toCategoryId !== undefined && start.amountMinor !== undefined;
  const withMoney = [
    ...data.view.rows.map((r) => ({ key: r.categoryId, leftMinor: r.leftMinor, goal: false })),
    ...data.view.goals.map((g) => ({ key: goalKey(g.goalId), leftMinor: g.leftMinor, goal: true })),
  ]
    .filter((r) => r.leftMinor > 0)
    .sort((a, b) => b.leftMinor - a.leftMinor);
  const categories = groups
    .filter((g) => g.kind !== 'income' && g.kind !== 'transfer')
    .flatMap((g) => g.categories)
    .filter((c) => !c.archived && !excluded.has(c.id));
  const goalLines = data.goals.filter((g) => !g.archived);
  const [to, setTo] = useState<string | null>(start.toCategoryId ?? null);
  const [from, setFrom] = useState<string | null>(
    withMoney.find((r) => r.key !== start.toCategoryId)?.key ?? null,
  );
  const [amount, setAmount] = useState<number | null>(start.amountMinor ?? null);
  const available = withMoney.find((r) => r.key === from)?.leftMinor ?? 0;
  const side = (key: string | null, which: 'from' | 'to') => {
    const goal = key ? goalOf(key) : null;
    return goal ? { [`${which}GoalId`]: goal } : { [`${which}CategoryId`]: key };
  };
  const save = useMutation({
    mutationFn: () =>
      api('POST', `${base(householdId)}/budgets/${data.budget.id}/months/${data.month}/moves`, {
        body: { ...side(from, 'from'), ...side(to, 'to'), amountMinor: amount },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', data.budget.id],
      });
      toast(`Moved ${fmt(amount ?? 0)} from ${name(from!)} to ${name(to!)}.`);
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  const ready = !!from && !!to && from !== to && !!amount && amount > 0;
  return (
    <Dialog
      title={cover ? `Cover ${name(start.toCategoryId!)}` : 'Move money'}
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <div className="space-y-4">
        {cover ? (
          <p className="text-sm text-muted">Overspent by {fmt(start.amountMinor!)}.</p>
        ) : null}
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        {withMoney.length === 0 ? (
          <Alert tone="info">
            Nothing has money available to move. Assign more from Ready to assign instead.
          </Alert>
        ) : null}
        <AmountInput
          label="Move"
          currency={data.currency}
          value={amount}
          onChange={setAmount}
          errorMessage={
            from && amount && amount > available
              ? `${name(from)} has ${fmt(available)}.`
              : undefined
          }
        />
        <Select
          label="From"
          value={from}
          onChange={(v) => setFrom(v ? String(v) : null)}
          isDisabled={withMoney.length === 0}
        >
          {withMoney
            .filter((r) => r.key !== to)
            .map((r) => (
              <SelectItem key={r.key} id={r.key} textValue={name(r.key)}>
                {name(r.key)} · {fmt(r.leftMinor)} {r.goal ? 'to move' : 'available'}
              </SelectItem>
            ))}
        </Select>
        {cover ? null : (
          <Select label="To" value={to} onChange={(v) => setTo(v ? String(v) : null)}>
            <SelectSection title="Categories">
              {categories
                .filter((c) => c.id !== from)
                .map((c) => (
                  <SelectItem key={c.id} id={c.id} textValue={c.name}>
                    <CategoryName c={c} />
                  </SelectItem>
                ))}
            </SelectSection>
            {goalLines.length ? (
              <SelectSection title="Goals">
                {goalLines
                  .filter((g) => goalKey(g.id) !== from)
                  .map((g) => (
                    <SelectItem key={goalKey(g.id)} id={goalKey(g.id)} textValue={g.name}>
                      {g.name}
                    </SelectItem>
                  ))}
              </SelectSection>
            ) : null}
          </Select>
        )}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            isDisabled={!ready || (amount ?? 0) > available}
            isPending={save.isPending}
            onPress={() => save.mutate()}
          >
            Move {amount ? fmt(amount) : ''}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// ── 50/30/20 (§3.3, #101) ────────────────────────────────────────────────────────────────────

/** What fills each bucket, for the preset's keys; a bucket you add holds what you move into it. */
const BUCKET_NOTES: Record<string, string> = {
  needs: 'Fixed groups, and categories you’ve moved here',
  wants: 'Flexible and non-monthly groups',
  savings: 'The savings group, and money moved to savings and investment accounts',
};

/** The bucket a category's group kind puts it in (D10), as the engine reads it. */
const kindBucket = (kind: CategoryGroup['kind']): string | null =>
  kind === 'fixed'
    ? 'needs'
    : kind === 'flexible' || kind === 'non_monthly'
      ? 'wants'
      : kind === 'savings'
        ? 'savings'
        : null;

/**
 * A month split by percentage: what's split, then a card per bucket with its share, what it's
 * spent, and its biggest categories, each of which can move to another bucket (D10). No limits.
 */
function PercentageBody({
  data,
  groups,
  householdId,
  onOpen,
  onSplit,
}: {
  data: BudgetMonth & { view: PercentageMonth };
  groups: CategoryGroup[];
  householdId: string;
  onOpen: (e: { categoryId: string }) => void;
  onSplit?: (() => void) | undefined;
}) {
  const { view, currency } = data;
  const queryClient = useQueryClient();
  const progress = monthProgress(data);
  const shared = data.budget.scope === 'household';
  const money = (minor: number) => (
    <Amount minor={minor} currency={currency} kind="balance" whole />
  );
  const kindOf = new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, g.kind] as const)));
  const move = useMutation({
    mutationFn: ({ categoryId, bucket }: { categoryId: string; bucket: string | null }) =>
      api('PUT', `${base(householdId)}/budgets/${data.budget.id}/categories/${categoryId}`, {
        body: { bucket },
      }),
    onSuccess: (_, { categoryId, bucket }) => {
      const to = view.buckets.find(
        (b) => b.key === (bucket ?? kindBucket(kindOf.get(categoryId)!)),
      );
      toast(`${categoryName(groups, categoryId)} counts in ${to?.name ?? 'its own bucket'} now.`);
      return queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', data.budget.id],
      });
    },
    onError: (e) => toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' }),
  });
  const splitName = view.settings.buckets.map((b) => b.percent).join('/');
  const baseNote =
    view.base.income === 'expected'
      ? 'income you expect'
      : !shared && view.base.kind === 'after_contributions' && view.contributionsMinor
        ? 'income after contributions'
        : 'income this month';
  const moveMenu = (categoryId: string, current: string) =>
    data.canEdit && view.buckets.length > 1 ? (
      <MenuTrigger>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Move ${categoryName(groups, categoryId)} to another bucket`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
        <Menu placement="bottom end">
          {view.buckets
            .filter((b) => b.key !== current)
            .map((b) => (
              <MenuItem
                key={b.key}
                onAction={() =>
                  move.mutate({
                    categoryId,
                    // Back where its group's kind puts it: no setting of its own.
                    bucket: kindBucket(kindOf.get(categoryId)!) === b.key ? null : b.key,
                  })
                }
              >
                Count in {b.name}
              </MenuItem>
            ))}
        </Menu>
      </MenuTrigger>
    ) : null;

  return (
    <>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4">
        <Stat label={shared ? 'Money in' : 'Your income'}>
          {money(view.incomeMinor + (shared ? view.contributionsMinor : 0))}
        </Stat>
        {!shared && view.contributionsMinor ? (
          <Stat label="To Ours" note="your contribution this month">
            {money(-view.contributionsMinor)}
          </Stat>
        ) : (
          <Stat label="Spent">{money(view.totals.spentMinor)}</Stat>
        )}
        <Stat label={`Split by ${splitName}`} note={baseNote}>
          {money(view.base.amountMinor)}
        </Stat>
        <Stat
          label={view.totals.notSpentMinor < 0 ? 'Spent beyond it' : 'Not spent yet'}
          noteTone={view.totals.notSpentMinor < 0 ? 'danger' : undefined}
        >
          {money(Math.abs(view.totals.notSpentMinor))}
        </Stat>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        {view.buckets.map((b) => {
          const share = view.base.amountMinor > 0 ? b.spentMinor / view.base.amountMinor : 0;
          const used = b.targetMinor > 0 ? Math.min(1, b.spentMinor / b.targetMinor) : 0;
          const over = b.spentMinor > b.targetMinor;
          return (
            <section
              key={b.key}
              aria-label={`${b.name}, ${b.percent}%`}
              className="space-y-3 rounded-xl border border-border bg-surface p-4"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-semibold">
                  {b.name} · {b.percent}%
                </h3>
                <span
                  className={clsx(
                    'text-sm',
                    over ? (b.saving ? 'text-accent-text' : 'text-danger') : 'text-muted',
                  )}
                >
                  {Math.round(share * 100)}% so far
                </span>
              </div>
              <p className="text-xs text-muted">
                {BUCKET_NOTES[b.key] ?? 'Categories you’ve moved here'}
              </p>
              <div
                className="relative h-2 rounded-full bg-surface-2"
                role="meter"
                aria-label={`${b.name}: ${Math.round(used * 100)}% of its share`}
                aria-valuenow={Math.round(used * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={clsx(
                    'h-full rounded-full',
                    over && !b.saving ? 'bg-danger' : 'bg-accent',
                  )}
                  style={{ width: `${used * 100}%` }}
                />
                {progress !== null && !b.saving ? (
                  <span
                    aria-hidden
                    className="absolute -top-1 -bottom-1 w-0.5 bg-fg/40"
                    style={{ left: `${progress * 100}%` }}
                  />
                ) : null}
              </div>
              <p className="text-sm">
                <span className="font-semibold">{money(b.spentMinor)}</span>{' '}
                <span className="text-muted">of {money(b.targetMinor)}</span>
              </p>
              {b.categories.length || b.movedToSavingsMinor || b.goals.length ? (
                <ul className="divide-y divide-border text-sm">
                  {b.categories.map((c) => (
                    <li key={c.categoryId} className="flex items-center gap-2 py-1">
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left hover:underline"
                        onClick={() => onOpen({ categoryId: c.categoryId })}
                      >
                        {categoryName(groups, c.categoryId)}
                      </button>
                      {money(c.spentMinor)}
                      {moveMenu(c.categoryId, b.key)}
                    </li>
                  ))}
                  {b.movedToSavingsMinor ? (
                    <li className="flex items-center gap-2 py-1">
                      <span className="min-w-0 flex-1 truncate">
                        Moved to savings and investment accounts
                      </span>
                      {money(b.movedToSavingsMinor)}
                    </li>
                  ) : null}
                  {/* What reached goals (G5): saving goals' share of the line above, and extra
                      paid on debts, which is added. */}
                  {b.goals.map((g) => {
                    const goal = data.goals.find((x) => x.id === g.goalId);
                    if (!goal) return null;
                    return (
                      <li
                        key={g.goalId}
                        className={clsx(
                          'flex items-center gap-2 py-1',
                          goal.kind === 'save' && 'pl-3 text-muted',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {goal.kind === 'pay_down'
                            ? `Extra paid on ${goal.name}`
                            : `Toward ${goal.name}`}
                        </span>
                        {money(g.movedMinor)}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-muted">Nothing yet this month.</p>
              )}
            </section>
          );
        })}
      </div>

      {view.notInBucket.length ? (
        <div className="rounded-xl border border-border bg-surface px-4 py-3 text-sm">
          <p className="font-medium">Not in a bucket</p>
          <ul className="divide-y divide-border">
            {view.notInBucket.map((c) => (
              <li key={c.categoryId} className="flex items-center gap-2 py-1">
                <span className="min-w-0 flex-1 truncate">
                  {categoryName(groups, c.categoryId)}
                </span>
                {money(c.spentMinor)}
                {moveMenu(c.categoryId, '')}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-sm text-muted">
        Buckets follow each category group’s kind. Move a category between buckets from its menu.
        {onSplit ? (
          <Button variant="ghost" size="sm" onPress={onSplit}>
            Change the split
          </Button>
        ) : null}
      </p>
    </>
  );
}

/** 50/30/20's split (§3.3): bucket names and shares adding up to 100%, and what's split (D11). */
function SplitDialog({
  householdId,
  data,
  onClose,
}: {
  householdId: string;
  data: BudgetMonth & { view: PercentageMonth };
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const s = data.view.settings;
  const shared = data.budget.scope === 'household';
  const [buckets, setBuckets] = useState(s.buckets.map((b) => ({ ...b, text: String(b.percent) })));
  const [baseKind, setBaseKind] = useState(s.base);
  const [income, setIncome] = useState(s.income);
  const [expected, setExpected] = useState<number | null>(s.expectedMinor);
  const total = buckets.reduce((sum, b) => sum + (Number(b.text) || 0), 0);
  const set = (i: number, patch: Partial<(typeof buckets)[number]>) =>
    setBuckets(buckets.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const save = useMutation({
    mutationFn: () =>
      api('PUT', `${base(householdId)}/budgets/${data.budget.id}/months/${data.month}/percentage`, {
        body: {
          buckets: buckets.map(({ key, name, text }) => ({
            key,
            name: name.trim(),
            percent: Number(text),
          })),
          base: baseKind,
          income,
          expectedMinor: income === 'expected' ? expected : null,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', data.budget.id],
      });
      toast('Split saved.');
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  const valid =
    total === 100 &&
    buckets.every((b) => b.name.trim() && Number.isInteger(Number(b.text)) && Number(b.text) > 0) &&
    (income === 'actual' || expected !== null);
  return (
    <Dialog
      title="Change the split"
      size="lg"
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <div className="space-y-2">
          {buckets.map((b, i) => (
            <div key={b.key} className="flex items-end gap-2">
              <TextField
                label={i === 0 ? 'Bucket' : undefined}
                aria-label={i === 0 ? undefined : `Bucket ${i + 1}`}
                value={b.name}
                onChange={(name) => set(i, { name })}
                className="min-w-0 flex-1"
              />
              <TextField
                label={i === 0 ? 'Share (%)' : undefined}
                aria-label={i === 0 ? undefined : `${b.name || `Bucket ${i + 1}`} share`}
                value={b.text}
                inputMode="numeric"
                onChange={(text) => set(i, { text: text.replace(/[^0-9]/g, '') })}
                className="w-24"
              />
              <Button
                variant="ghost"
                size="sm"
                isDisabled={buckets.length === 1}
                onPress={() => setBuckets(buckets.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          <div className="flex items-center justify-between gap-3">
            <Button
              variant="secondary"
              size="sm"
              isDisabled={buckets.length >= 10}
              onPress={() =>
                setBuckets([
                  ...buckets,
                  { key: `bucket-${Date.now().toString(36)}`, name: '', percent: 0, text: '' },
                ])
              }
            >
              Add a bucket
            </Button>
            <span className={clsx('text-sm', total === 100 ? 'text-muted' : 'text-danger')}>
              {total}% of 100%
            </span>
          </div>
        </div>
        {shared ? null : (
          <RadioGroup
            label="Split"
            value={baseKind}
            onChange={(v) => setBaseKind(v as typeof baseKind)}
          >
            <Radio value="after_contributions">
              Income after contributions (what you send to Ours is budgeted there)
            </Radio>
            <Radio value="whole">The whole income, with contributions as a need</Radio>
          </RadioGroup>
        )}
        <RadioGroup label="Income" value={income} onChange={(v) => setIncome(v as typeof income)}>
          <Radio value="actual">What actually comes in each month</Radio>
          <Radio value="expected">A monthly figure I expect (for irregular pay)</Radio>
        </RadioGroup>
        {income === 'expected' ? (
          <AmountInput
            label="Expected each month"
            currency={data.currency}
            value={expected}
            onChange={setExpected}
          />
        ) : null}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isDisabled={!valid} isPending={save.isPending} onPress={() => save.mutate()}>
            Save
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

function moneyIn(data: BudgetMonth) {
  const { incomeMinor, contributionsMinor } = data.view;
  return incomeMinor + (data.budget.scope === 'household' ? contributionsMinor : 0);
}

function MoneyIn({ data, whole }: { data: BudgetMonth; whole?: boolean }) {
  const { contributionsMinor } = data.view;
  const shared = data.budget.scope === 'household';
  return (
    <Stat
      label="Money in"
      note={
        contributionsMinor === 0
          ? undefined
          : shared
            ? `${formatMinor(contributionsMinor, data.currency)} of it contributions`
            : `${formatMinor(contributionsMinor, data.currency)} went to Ours`
      }
    >
      <Amount minor={moneyIn(data)} currency={data.currency} kind="balance" whole={whole} />
    </Stat>
  );
}

function formatMinor(minor: number, currency: string) {
  return formatMoney(minor, currency);
}

/** The flexible number from this month on (§3.4). */
function FlexibleDialog({
  householdId,
  month,
  amountMinor,
  onClose,
}: {
  householdId: string;
  month: BudgetMonth;
  amountMinor: number;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState<number | null>(amountMinor);
  const save = useMutation({
    mutationFn: () =>
      api('PUT', `${base(householdId)}/budgets/${month.budget.id}/months/${month.month}/flexible`, {
        body: { amountMinor: amount ?? 0 },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', month.budget.id],
      });
      toast('Flexible spending saved.');
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  return (
    <Dialog title="Flexible spending" isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <AmountInput
          label={`From ${monthName(month.month)}`}
          currency={month.currency}
          value={amount}
          onChange={setAmount}
          description="Later months keep it until you change it. Earlier months keep theirs."
        />
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isPending={save.isPending} onPress={() => save.mutate()}>
            Save
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

/** A non-monthly category's yearly figure, a twelfth of it set aside each month (D12). */
function YearlyDialog({
  householdId,
  month,
  categoryId,
  yearlyMinor,
  name,
  onClose,
}: {
  householdId: string;
  month: BudgetMonth;
  categoryId: string;
  yearlyMinor: number | null;
  name: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState<number | null>(yearlyMinor);
  const save = useMutation({
    mutationFn: () =>
      api('PUT', `${base(householdId)}/budgets/${month.budget.id}/categories/${categoryId}`, {
        body: { yearlyMinor: amount },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', month.budget.id],
      });
      toast(`${name} saved.`);
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  return (
    <Dialog title={name} isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <AmountInput
          label="A year"
          currency={month.currency}
          value={amount}
          onChange={setAmount}
          description={
            amount
              ? `${formatMinor(Math.round(amount / 12), month.currency)} set aside each month, and spent from when it comes.`
              : 'A twelfth of it is set aside each month, and spent from when it comes.'
          }
        />
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isPending={save.isPending} onPress={() => save.mutate()}>
            Save
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// ── Change how you budget (§5, #104) ─────────────────────────────────────────────────────────

/** Switches strategy from this month or next, with a preview of the first month (D14). */
function StrategyDialog({
  household,
  month,
  onClose,
}: {
  household: Household;
  month: BudgetMonth;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const current = month.view.strategy;
  const choices = SWITCHABLE.filter((s) => s !== current);
  const [target, setTarget] = useState<StrategyName>(choices[0]!);
  const householdId = household.id;
  const now = thisMonth(household);
  const next = addMonths(now, 1);
  const [from, setFrom] = useState(next);
  const preview = useQuery({
    queryKey: ['households', householdId, 'budgets', month.budget.id, 'preview', target, from],
    queryFn: async () =>
      (
        await api<{ data: StrategyPreview }>(
          'GET',
          `${base(householdId)}/budgets/${month.budget.id}/strategy-preview?strategy=${target}&fromMonth=${from}`,
        )
      ).data,
  });
  const save = useMutation({
    mutationFn: () =>
      api('PUT', `${base(householdId)}/budgets/${month.budget.id}/strategy`, {
        body: { strategy: target, fromMonth: from },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'budgets'] });
      toast(`Your budget uses ${STRATEGY_NAMES[target].toLowerCase()} from ${monthName(from)}.`);
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  const p = preview.data;
  return (
    <Dialog
      title="Change how you budget"
      size="lg"
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <p className="text-sm text-muted">
          You budget with {STRATEGY_NAMES[current].toLowerCase()} now. Nothing is deleted: every
          amount you’ve set is kept, and switching back brings it all back.
        </p>
        <RadioGroup
          label="Budget with"
          value={target}
          onChange={(v) => setTarget(v as StrategyName)}
        >
          {choices.map((s) => (
            <RadioCard
              key={s}
              value={s}
              title={STRATEGY_NAMES[s]}
              description={STRATEGY_DESCRIPTIONS[s]}
            />
          ))}
        </RadioGroup>
        <RadioGroup label="Starting" value={from} onChange={setFrom}>
          <RadioCard
            value={next}
            title={monthName(next)}
            description={`${monthName(now)} stays as it is.`}
          />
          <RadioCard value={now} title={monthName(now)} description="This month, as it stands." />
        </RadioGroup>
        {preview.isPending ? (
          <Skeleton className="h-24" />
        ) : p ? (
          <div className="space-y-1 rounded-xl border border-border p-3 text-sm">
            <p className="font-medium">In {monthName(p.fromMonth)}</p>
            {p.after.strategy === 'flex' ? (
              <>
                <p>
                  Flexible spending:{' '}
                  <Amount
                    minor={p.after.flexible.budgetedMinor}
                    currency={month.currency}
                    kind="balance"
                  />
                  , your flexible categories’ limits added up.
                </p>
                <p>
                  Fixed costs:{' '}
                  <Amount
                    minor={p.after.totals.fixedBudgetedMinor}
                    currency={month.currency}
                    kind="balance"
                  />
                  , their limits as they are.
                </p>
                <p className="text-muted">
                  Non-monthly categories save up once you give them a yearly amount.
                </p>
              </>
            ) : p.after.strategy === 'percentage' ? (
              <>
                <p>
                  Split by 50/30/20:{' '}
                  <Amount
                    minor={p.after.base.amountMinor}
                    currency={month.currency}
                    kind="balance"
                  />{' '}
                  this month.{' '}
                  {p.after.buckets
                    .map((b) => `${b.name} ${formatMinor(b.targetMinor, month.currency)}`)
                    .join(', ')}
                  .
                </p>
                <p className="text-muted">
                  Categories count in a bucket by their group’s kind; no limits per category. Your
                  limits stay saved, for switching back.
                </p>
              </>
            ) : p.after.strategy === 'zero_based' ? (
              <>
                <p>
                  Ready to assign:{' '}
                  <Amount
                    minor={p.after.ready.readyMinor}
                    currency={month.currency}
                    kind="balance"
                  />
                  , with your limits as what’s assigned (
                  <Amount
                    minor={p.after.ready.assignedMinor}
                    currency={month.currency}
                    kind="balance"
                  />
                  ).
                </p>
                <p className="text-muted">
                  Each month after starts with nothing assigned, and assigns from what’s come in.
                  What a category doesn’t spend stays in it.
                </p>
              </>
            ) : (
              <p>
                Each category’s limit as you last set it:{' '}
                <Amount
                  minor={p.after.totals.budgetedMinor}
                  currency={month.currency}
                  kind="balance"
                />{' '}
                in all.
                {current === 'flex'
                  ? ' The flexible number stays saved, for switching back.'
                  : current === 'zero_based'
                    ? ' What’s left in each category stays only where rollover is on.'
                    : ''}
              </p>
            )}
          </div>
        ) : null}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isPending={save.isPending} onPress={() => save.mutate()}>
            Switch from {monthName(from)}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// ── Fill amounts: copy last month, 3-month average, templates (#105) ────────────────────────

/** The fill actions, in the header's menu and the phone's. */
function FillItems({
  month,
  onFill,
  onSave,
}: {
  month: string;
  onFill: (source: FillMonth['source']) => void;
  onSave: () => void;
}) {
  return (
    <>
      <MenuItem onAction={() => onFill('last_month')}>
        {`Copy ${monthName(addMonths(month, -1))}`}
      </MenuItem>
      <MenuItem onAction={() => onFill('average')}>Use 3-month average</MenuItem>
      <MenuItem onAction={() => onFill('template')}>Use a template</MenuItem>
      <MenuItem onAction={onSave}>Save as a template</MenuItem>
    </>
  );
}

/**
 * Fills a month's amounts from last month, the 3-month average or a template, with a preview of
 * what changes first. The source's amounts replace the month's; categories it doesn't mention
 * keep theirs.
 */
function FillDialog({
  householdId,
  month,
  groups,
  initial,
  onClose,
}: {
  householdId: string;
  month: BudgetMonth;
  groups: CategoryGroup[];
  initial: FillMonth['source'];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const budgetId = month.budget.id;
  const templates = useQuery(budgetTemplatesQuery(householdId, budgetId));
  const [source, setSource] = useState<FillMonth['source']>(initial);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const chosenTemplate = templateId ?? templates.data?.[0]?.id ?? null;
  const ready = source !== 'template' || chosenTemplate !== null;
  const query = `source=${source}${source === 'template' && chosenTemplate ? `&templateId=${chosenTemplate}` : ''}`;
  const preview = useQuery({
    queryKey: ['households', householdId, 'budgets', budgetId, 'fill', month.month, query],
    queryFn: async () =>
      (
        await api<{ data: FillPreview }>(
          'GET',
          `${base(householdId)}/budgets/${budgetId}/months/${month.month}/fill-preview?${query}`,
        )
      ).data,
    enabled: ready,
    retry: false,
  });
  const save = useMutation({
    mutationFn: () =>
      api('POST', `${base(householdId)}/budgets/${budgetId}/months/${month.month}/fill`, {
        body: source === 'template' ? { source, templateId: chosenTemplate } : { source },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['households', householdId, 'budgets', budgetId],
      });
      toast(`${monthName(month.month)}’s amounts are filled.`);
      onClose();
    },
  });
  const err = save.error as ApiError | null;
  const previewErr = preview.error as ApiError | null;
  const p = preview.data;
  const order = new Map(groups.flatMap((g) => g.categories).map((c, i) => [c.id, i]));
  const changes = [...(p?.changes ?? [])].sort(
    (a, b) => (order.get(a.categoryId) ?? 0) - (order.get(b.categoryId) ?? 0),
  );
  const money = (minor: number) => (
    <Amount minor={minor} currency={month.currency} kind="balance" />
  );
  const last = addMonths(month.month, -1);
  const nothing = p !== undefined && changes.length === 0 && p.flexible === null;
  return (
    <Dialog
      title={`Fill ${monthName(month.month)}`}
      size="lg"
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <div className="space-y-4">
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <RadioGroup
          label="Fill with"
          value={source}
          onChange={(v) => setSource(v as FillMonth['source'])}
        >
          <RadioCard
            value="last_month"
            title={`Copy ${monthName(last)}`}
            description="Its amounts, as they were."
          />
          <RadioCard
            value="average"
            title="3-month average"
            description="What was spent in the last three full months, rounded to $5. Only spending you can see counts."
          />
          <RadioCard value="template" title="A template" description="Amounts you saved." />
        </RadioGroup>
        {source === 'template' ? (
          templates.data && templates.data.length > 0 ? (
            <Select
              label="Template"
              value={chosenTemplate}
              onChange={(v) => setTemplateId(v ? String(v) : null)}
            >
              {templates.data.map((t) => (
                <SelectItem key={t.id} id={t.id} textValue={t.name}>
                  {t.name}
                </SelectItem>
              ))}
            </Select>
          ) : templates.isPending ? (
            <Skeleton className="h-10" />
          ) : (
            <p className="text-sm text-muted">
              No templates yet. Save a month as a template from the Fill amounts menu.
            </p>
          )
        ) : null}
        {!ready ? null : preview.isPending ? (
          <Skeleton className="h-24" />
        ) : previewErr ? (
          <p className="rounded-xl border border-border p-3 text-sm text-muted">
            {previewErr.title}. {previewErr.detail ?? ''}
          </p>
        ) : p ? (
          <div className="space-y-2 rounded-xl border border-border p-3 text-sm">
            <p className="font-medium">
              {nothing
                ? 'Nothing would change: the amounts already match.'
                : p.source === 'average' && p.months.length < 3
                  ? `What changes (averaged over ${p.months.length === 1 ? '1 month' : `${p.months.length} months`} with spending)`
                  : 'What changes'}
            </p>
            {changes.length ? (
              <ul className="divide-y divide-border">
                {changes.map((c) => (
                  <li key={c.categoryId} className="flex items-center justify-between gap-3 py-1.5">
                    <span className="min-w-0 truncate">{categoryName(groups, c.categoryId)}</span>
                    <span className="shrink-0 tabular-nums">
                      <span className="text-muted">{money(c.beforeMinor)}</span> →{' '}
                      <span className="font-medium">{money(c.afterMinor)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {p.flexible ? (
              <p className="flex items-center justify-between gap-3">
                <span>Flexible spending</span>
                <span className="tabular-nums">
                  <span className="text-muted">{money(p.flexible.beforeMinor)}</span> →{' '}
                  <span className="font-medium">{money(p.flexible.afterMinor)}</span>
                </span>
              </p>
            ) : null}
            {nothing ? null : (
              <p className="text-muted">
                {month.view.strategy === 'percentage'
                  ? '50/30/20 splits by bucket, so it doesn’t use these amounts. They’re kept for if you switch back. '
                  : ''}
                Categories not listed keep their amounts.
                {month.view.strategy === 'zero_based'
                  ? ''
                  : ' Later months without amounts of their own follow this one.'}
              </p>
            )}
            {p.allowances.length ? (
              <p className="text-muted">
                {p.allowances.map((id) => categoryName(groups, id)).join(', ')}{' '}
                {p.allowances.length === 1
                  ? 'keeps its amount: it’s'
                  : 'keep their amounts: they’re'}{' '}
                {p.allowances.length === 1 ? 'an allowance' : 'allowances'}, set in the shared
                budget.
              </p>
            ) : null}
          </div>
        ) : null}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            isPending={save.isPending}
            isDisabled={!p || nothing || previewErr !== null}
            onPress={() => save.mutate()}
          >
            Fill {monthName(month.month)}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

/** Saves the month's amounts as a template, and lists the budget's templates to delete. */
function TemplatesDialog({
  householdId,
  month,
  onClose,
}: {
  householdId: string;
  month: BudgetMonth;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const budgetId = month.budget.id;
  const templates = useQuery(budgetTemplatesQuery(householdId, budgetId));
  const [name, setName] = useState('');
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ['households', householdId, 'budgets', budgetId, 'templates'],
    });
  const save = useMutation({
    mutationFn: () =>
      api('POST', `${base(householdId)}/budgets/${budgetId}/templates`, {
        body: { name: name.trim(), month: month.month },
      }),
    onSuccess: async () => {
      await refresh();
      toast(`Saved ${monthName(month.month)} as “${name.trim()}”.`);
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api('DELETE', `${base(householdId)}/budgets/${budgetId}/templates/${id}`),
    onSuccess: refresh,
    onError: (e) => toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' }),
  });
  const err = save.error as ApiError | null;
  return (
    <Dialog title="Save as a template" isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        {err ? <Alert>{err.detail ?? err.title}</Alert> : null}
        <p className="text-sm text-muted">
          Saves {monthName(month.month)}’s amounts under a name, to fill a month with later.
          {month.budget.scope === 'household'
            ? ' Everyone who sees this budget sees its templates.'
            : ' Only you see them.'}
        </p>
        <TextField label="Name" value={name} onChange={setName} isRequired maxLength={60} />
        {templates.data && templates.data.length > 0 ? (
          <section className="space-y-1">
            <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Templates</h3>
            <ul className="divide-y divide-border text-sm">
              {templates.data.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-1">
                  <span className="min-w-0 truncate">{t.name}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    isPending={remove.isPending && remove.variables === t.id}
                    onPress={() => remove.mutate(t.id)}
                  >
                    Delete
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button type="submit" isPending={save.isPending} isDisabled={!name.trim()}>
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// ── The year at a glance (§6, #106) ──────────────────────────────────────────────────────────

/** The fiscal year a month falls in, named by the calendar year it starts in. */
export function fiscalYearOf(month: string, startMonth: number): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m >= startMonth ? y : y - 1;
}

/** Switches between the month and the year, keeping the rest of the page's place. */
function ViewLink({
  view,
  year,
  children,
}: {
  view: 'month' | 'year';
  year?: number;
  children: React.ReactNode;
}) {
  const goTo = useGoToView();
  return (
    <Button variant="ghost" size="sm" onPress={() => goTo(view, year)}>
      {children}
    </Button>
  );
}

/** Switches between the month and the year at a glance, keeping the rest of the address. */
function useGoToView() {
  const navigate = useNavigate();
  return (view: 'month' | 'year', year?: number) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => {
        const { view: _view, year: _year, ...rest } = prev;
        return view === 'year'
          ? { ...rest, view: 'year', ...(year ? { year: String(year) } : {}) }
          : rest;
      },
      replace: true,
    });
}

function YearView({
  household,
  budget,
  year,
}: {
  household: Household;
  budget: BudgetSummary;
  year: number;
}) {
  const navigate = useNavigate();
  const groups = useQuery(categoriesQuery(household.id)).data ?? [];
  const data = useQuery({
    queryKey: ['households', household.id, 'budgets', budget.id, 'year', year],
    queryFn: async () =>
      (
        await api<{ data: BudgetYear }>(
          'GET',
          `${base(household.id)}/budgets/${budget.id}/years/${year}`,
        )
      ).data,
  });
  const go = (y: number) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, view: 'year', year: String(y) }),
      replace: true,
    });
  const current = thisMonth(household);
  const currency = household.baseCurrency;
  const short = (m: string) =>
    new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'short',
      timeZone: 'UTC',
    });
  const exponent = minorUnitExponent(currency);
  const wholeFormat = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  });
  const whole = (minor: number) => wholeFormat.format(Math.round(minor / 10 ** exponent));
  const y = data.data;
  const order = groups.flatMap((g) => g.categories.map((c) => c.id));
  const rows = y
    ? [...y.rows].sort((a, b) => order.indexOf(a.categoryId) - order.indexOf(b.categoryId))
    : [];
  // On a narrow screen the table scrolls: open it at this month, not at the year's first.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    const cell = box?.querySelector<HTMLElement>('[data-current]');
    if (box && cell && box.scrollWidth > box.clientWidth) {
      box.scrollLeft = Math.max(0, cell.offsetLeft - box.clientWidth / 2);
    }
  }, [y]);
  const yearLabel =
    household.fiscalYearStartMonth === 1 ? String(year) : `${year}–${String(year + 1).slice(2)}`;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Year">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Previous year"
            onPress={() => go(year - 1)}
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
          <span className="min-w-20 text-center text-sm font-medium" aria-live="polite">
            {yearLabel}
          </span>
          <Button variant="ghost" size="icon" aria-label="Next year" onPress={() => go(year + 1)}>
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        </div>
        <ViewLink view="month">Month view</ViewLink>
      </div>
      <p className="text-sm text-muted">
        Spent each month, to the dollar. Months ahead show what’s budgeted. Red is over that month’s
        limit.
        {y && household.budgetMonthStartDay !== 1
          ? ` Months start on the ${ordinal(household.budgetMonthStartDay)}, so this year runs ${longDate(y.from)} – ${longDate(y.to)}.`
          : null}
      </p>
      {data.isPending ? (
        <Skeleton className="h-64" />
      ) : data.isError || !y ? (
        <Alert>Couldn’t load {yearLabel}. Try again in a moment.</Alert>
      ) : rows.length === 0 ? (
        <EmptyState icon={PiggyBank} title={`Nothing in ${yearLabel}`}>
          <p>No spending or limits in this budget’s categories that year.</p>
        </EmptyState>
      ) : (
        <div ref={scroller} className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full min-w-[56rem] text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted">
                <th
                  scope="col"
                  className="sticky left-0 bg-surface px-3 py-2 text-left font-medium"
                >
                  Category
                </th>
                {y.months.map((m) => (
                  <th
                    key={m}
                    scope="col"
                    data-current={m === current ? '' : undefined}
                    title={monthDates(m, household.budgetMonthStartDay) ?? undefined}
                    className={clsx('px-2 py-2 text-right font-medium', m === current && 'text-fg')}
                  >
                    {short(m)}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Spent
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Budgeted
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.categoryId}>
                  <th
                    scope="row"
                    className="sticky left-0 max-w-44 truncate bg-surface px-3 py-2 text-left font-normal"
                  >
                    {categoryName(groups, r.categoryId)}
                  </th>
                  {r.months.map((cell, i) => {
                    const m = y.months[i]!;
                    const ahead = m > current;
                    const over =
                      cell.budgetedMinor !== null && cell.spentMinor > cell.budgetedMinor;
                    return (
                      <td
                        key={m}
                        className={clsx(
                          'px-2 py-2 text-right tabular-nums',
                          ahead ? 'text-muted' : over && 'text-danger',
                        )}
                      >
                        {ahead
                          ? cell.budgetedMinor !== null
                            ? whole(cell.budgetedMinor)
                            : '—'
                          : cell.spentMinor
                            ? whole(cell.spentMinor)
                            : '—'}
                        {!ahead && over ? <span className="sr-only"> (over)</span> : null}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                    {whole(r.spentMinor)}
                  </td>
                  <td className="px-3 py-2 text-right text-muted tabular-nums">
                    {r.budgetedMinor ? whole(r.budgetedMinor) : '—'}
                  </td>
                </tr>
              ))}
              {y.flexible.some((f) => f !== null) ? (
                <tr>
                  <th
                    scope="row"
                    className="sticky left-0 bg-surface px-3 py-2 text-left font-normal"
                  >
                    Flexible spending
                  </th>
                  {y.flexible.map((f, i) => (
                    <td key={y.months[i]} className="px-2 py-2 text-right text-muted tabular-nums">
                      {f === null ? '' : whole(f)}
                    </td>
                  ))}
                  <td />
                  <td className="px-3 py-2 text-right text-muted tabular-nums">
                    {whole(y.flexible.reduce<number>((s, f) => s + (f ?? 0), 0))}
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr className="border-t border-border font-semibold">
                <th scope="row" className="sticky left-0 bg-surface px-3 py-2 text-left">
                  Total spent
                </th>
                {y.spentMinor.map((v, i) => (
                  <td key={y.months[i]} className="px-2 py-2 text-right tabular-nums">
                    {y.months[i]! > current ? '' : v ? whole(v) : '—'}
                  </td>
                ))}
                <td className="px-3 py-2 text-right tabular-nums">
                  {whole(y.spentMinor.reduce((s, v) => s + v, 0))}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="text-xs text-muted">
        Years follow the household’s fiscal year, set in Household settings.
      </p>
    </>
  );
}
