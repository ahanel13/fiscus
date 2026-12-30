// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlow, CashFlowBucket, HouseholdMember } from '@fiscus/shared';
import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { BarChart3 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  accountsQuery,
  cashFlowBreakdownQuery,
  cashFlowQuery,
  householdQuery,
  membersQuery,
} from '../api/queries.js';
import { Amount } from '../components/Amount.js';
import { CashFlowChart } from '../components/CashFlowChart.js';
import { nameOfPeriod, partialNote, periodName } from '../components/PeriodChart.js';
import { CashFlowTotalsRow, contributionLine } from '../components/CashFlowTotals.js';
import { EmptyState } from '../components/EmptyState.js';
import { ExportButton, PrintHeading } from '../components/ExportDialog.js';
import { FlowDiagram } from '../components/FlowDiagram.js';
import { PageHeader } from '../components/PageHeader.js';
import { ReportTabs } from '../components/ReportTabs.js';
import { PeriodPicker, useReportView, ViewToggle } from '../components/ReportView.js';
import { ReportControls } from '../components/ReportControls.js';
import {
  Alert,
  Button,
  ButtonLink,
  Card,
  LoadingRegion,
  Skeleton,
  useToday,
} from '../components/ui.js';
import { type Lens, lensVisible, parseLens } from '../lib/lens.js';
import {
  customRange,
  formatSpan,
  granularityToAsk,
  rangeName,
  rangeParams,
} from '../lib/ranges.js';
import { aboutReport } from '../lib/report-about.js';
import { cashFlowSheet } from '../lib/report-sheets.js';
import { moneyFlow } from '../lib/money-flow.js';
import { SMALL, useMediaQuery } from '../lib/media.js';
import { useRange } from '../lib/use-range.js';

// Reports (M7, reports walkthrough §2). Cash flow first; spending, income and net worth join it.

/** /reports opens the first report, keeping the range and lens it was opened with. */
export function ReportsIndex() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  return <Navigate to={`/h/${householdId}/reports/cash-flow`} search={(s: object) => s} replace />;
}

/** Money in, out and net by period, what made a period up, and the transactions behind it (R6). */
export function CashFlowReportPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const accounts = useQuery(accountsQuery(householdId, 'all'));
  const search = useSearch({ strict: false }) as { lens?: string };
  const showLens = lensVisible(household, members.length);
  const lens: Lens = showLens ? parseLens(search.lens) : 'all';
  const range = useRange(household, 'reports', 'last_6m');
  const query = useQuery({
    ...cashFlowQuery(
      householdId,
      lens,
      rangeParams(range.selection, granularityToAsk(range.selection, range.granularity)),
    ),
    placeholderData: keepPreviousData,
  });
  const today = useToday();
  const rangeLabel = rangeName(range.selection, query.data?.range.partial ?? false);
  const about = aboutReport({
    household,
    members,
    lens,
    showLens,
    rangeLabel,
    range: query.data?.range,
    today,
  });

  return (
    <>
      <PageHeader title="Cash flow" showLens={showLens} members={members} />
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 md:px-8">
        <ReportTabs householdId={householdId} />
        {accounts.isPending ? (
          // Not the controls yet: with no accounts there's nothing for them to change.
          <LoadingRegion label="Loading cash flow">
            <Skeleton className="h-96" />
          </LoadingRegion>
        ) : accounts.data?.length === 0 ? (
          <NothingToReport householdId={householdId} />
        ) : (
          <>
            <PrintHeading what="Cash flow" about={about} />
            <ReportControls
              state={range}
              answered={query.data?.range}
              action={
                <ExportButton
                  householdId={householdId}
                  what="Cash flow"
                  about={about}
                  isDisabled={!query.data || query.isPlaceholderData}
                  sheet={() =>
                    cashFlowSheet(
                      query.data!,
                      contributionLine(query.data!, lens).label,
                      (b) => nameOfPeriod(b, query.data!.range.granularity ?? 'month', today),
                      ['Cash flow', ...about],
                    )
                  }
                  filters={{ lens, flow: 'any', range: customRange(query.data?.range) }}
                />
              }
            />
            {query.isPending ? (
              <LoadingRegion label="Loading cash flow">
                <Skeleton className="h-96" />
              </LoadingRegion>
            ) : query.isError ? (
              <Alert>
                <span className="mr-3">Couldn’t load this report.</span>
                <Button size="sm" variant="secondary" onPress={() => void query.refetch()}>
                  Try again
                </Button>
              </Alert>
            ) : (
              // The old numbers stay, dimmed, until the new range's are here.
              <div
                aria-busy={query.isPlaceholderData}
                className={clsx('space-y-5', query.isPlaceholderData && 'opacity-60')}
              >
                <CashFlowReport
                  flow={query.data}
                  householdId={householdId}
                  members={members}
                  lens={lens}
                  rangeLabel={rangeLabel}
                  onAllTime={
                    range.selection.range === 'all_time' ? null : () => range.setRange('all_time')
                  }
                />
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** What a report shows before there are any accounts. */
export function NothingToReport({ householdId }: { householdId: string }) {
  return (
    <EmptyState icon={BarChart3} title="Nothing to report yet">
      <p>
        Reports are made from your transactions. Add an account or import a file, and they fill in.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <ButtonLink to="/h/$householdId/accounts" params={{ householdId }}>
          Add an account
        </ButtonLink>
        <ButtonLink variant="secondary" to="/h/$householdId/import" params={{ householdId }}>
          Import a file
        </ButtonLink>
      </div>
    </EmptyState>
  );
}

function CashFlowReport({
  flow,
  householdId,
  members,
  lens,
  rangeLabel,
  onAllTime,
}: {
  flow: CashFlow;
  householdId: string;
  members: HouseholdMember[];
  lens: Lens;
  rangeLabel: string;
  onAllTime: (() => void) | null;
}) {
  const search = useSearch({ strict: false }) as { period?: string };
  const navigate = useNavigate();
  const today = useToday();
  const granularity = flow.range.granularity ?? 'month';
  // A phone has no room for the flow's names: its period's lists say the same (R5).
  const wide = useMediaQuery(SMALL);
  const [view, setView] = useReportView('flow');
  const { label: contributed, toOurs } = contributionLine(flow, lens);
  const contributions = contributed === null ? null : toOurs ? 'out' : 'in';
  const withData = flow.buckets.filter((b) => b.incomeMinor !== null);
  if (withData.length === 0) {
    return (
      <Card className="space-y-3 text-sm">
        <h2 className="text-base font-semibold">Nothing in this range</h2>
        <p className="text-muted">
          No money came in or went out in {formatSpan(flow.range.from, flow.range.to)}.
        </p>
        {onAllTime ? (
          <Button size="sm" variant="secondary" onPress={onAllTime}>
            Show all time
          </Button>
        ) : null}
      </Card>
    );
  }
  // The period up close is in the URL, so Back from its transactions returns to it.
  // Opens on the current one; by day, on the latest with money in it, as banks run a day behind.
  const latest =
    granularity === 'day'
      ? withData.findLast((b) => b.incomeMinor || b.spendingMinor || b.contributionsMinor)
      : undefined;
  const period = withData.find((b) => b.start === search.period) ?? latest ?? withData.at(-1)!;
  const select = (start: string) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, period: start }),
      replace: true,
      resetScroll: false,
    });
  return (
    <>
      <Card>
        <CashFlowTotalsRow
          flow={flow}
          members={members}
          lens={lens}
          period={period}
          rangeLabel={rangeLabel}
        />
      </Card>
      <Card className="space-y-4">
        {wide ? (
          <div className="flex min-h-9 flex-wrap items-center gap-3 print:hidden">
            <ViewToggle view={view} onChange={setView} other={{ value: 'flow', label: 'Flow' }} />
            {view === 'flow' ? (
              <PeriodPicker
                periods={withData}
                selected={period.start}
                name={nameOfPeriod(period, granularity, today)}
                onSelect={select}
              />
            ) : null}
          </div>
        ) : null}
        {wide && view === 'flow' ? (
          <PeriodFlow householdId={householdId} period={period} lens={lens} />
        ) : (
          <CashFlowChart
            flow={flow}
            selected={period.start}
            onSelect={select}
            contributions={contributions}
            contributionsLabel={contributed}
            today={today}
          />
        )}
      </Card>
      <div className="grid items-start gap-5 lg:grid-cols-[1.25fr_1fr]">
        <Card className="min-w-0">
          <PeriodTable
            flow={flow}
            periods={withData}
            selected={period.start}
            onSelect={select}
            contributions={contributions}
            contributionsLabel={contributed}
            today={today}
          />
        </Card>
        {/* On a phone, above the table: what's chosen shows without scrolling past every row. */}
        <Card className="min-w-0 max-lg:order-first">
          <PeriodDetail
            householdId={householdId}
            period={period}
            name={`${periodName(period, granularity, today)}${period.partial ? ` ${partialNote(period, today)}` : ''}`}
            lens={lens}
            contributionsLabel={contributed}
          />
        </Card>
      </div>
      <p className="text-xs text-muted">Counts what’s visible to you.</p>
      {flow.unconverted.length ? (
        <p className="text-xs text-muted">
          Not included yet:{' '}
          {flow.unconverted
            .map(
              (u) =>
                `${u.transactions.toLocaleString()} ${u.transactions === 1 ? 'transaction' : 'transactions'} in ${u.currency}`,
            )
            .join(', ')}
          .
        </p>
      ) : null}
    </>
  );
}

/** One period as a flow: the same categories as its lists, gathered into groups. */
function PeriodFlow({
  householdId,
  period,
  lens,
}: {
  householdId: string;
  period: CashFlowBucket;
  lens: Lens;
}) {
  const query = useQuery({
    ...cashFlowBreakdownQuery(householdId, lens, period.start, period.end),
    placeholderData: keepPreviousData,
  });
  if (query.isPending) {
    return (
      <LoadingRegion label="Loading the flow">
        <Skeleton className="h-80" />
      </LoadingRegion>
    );
  }
  if (query.isError) return <Alert>Couldn’t load the flow. Try again in a moment.</Alert>;
  return (
    <div inert={query.isPlaceholderData} className={clsx(query.isPlaceholderData && 'opacity-60')}>
      <FlowDiagram
        flow={moneyFlow(query.data.rows, period.contributionsMinor ?? 0)}
        currency={query.data.currency}
        linkOf={(e) =>
          e.categories === null
            ? null
            : {
                to: `/h/${householdId}/transactions`,
                search: {
                  range: 'custom',
                  from: period.start,
                  to: period.end,
                  flow: e.id.startsWith('in:') ? 'in' : 'out',
                  category: e.categories,
                  ...(lens !== 'all' ? { lens } : {}),
                },
              }
        }
      />
    </div>
  );
}

/** The chart's numbers, newest first. Choosing a period shows what made it up. */
function PeriodTable({
  flow,
  periods,
  selected,
  onSelect,
  contributions,
  contributionsLabel,
  today,
}: {
  flow: CashFlow;
  periods: CashFlowBucket[];
  selected: string;
  onSelect: (start: string) => void;
  contributions: 'in' | 'out' | null;
  contributionsLabel: string | null;
  today: string;
}) {
  // Whole units on a phone, so four columns fit; the period up close has the cents.
  const whole = !useMediaQuery(SMALL);
  const granularity = flow.range.granularity ?? 'month';
  const money = (minor: number | null) =>
    minor === null ? (
      '—'
    ) : (
      // Never red: a refund, or a week without a paycheck, is below zero and nothing's wrong.
      <Amount minor={minor} currency={flow.currency} kind="liability" whole={whole} />
    );
  const num = 'py-2 pl-3 text-right last:pr-1';
  const moved = (cell: ReactNode, side: 'in' | 'out', head = false) =>
    contributions !== side ? null : head ? (
      // On a phone there's no room; the totals above and the period's own panel have it.
      <th scope="col" className={clsx(num, 'font-medium max-sm:hidden')}>
        {cell}
      </th>
    ) : (
      <td className={clsx(num, 'max-sm:hidden')}>{cell}</td>
    );
  const row = (
    label: ReactNode,
    t: {
      incomeMinor: number | null;
      spendingMinor: number | null;
      contributionsMinor: number | null;
      netMinor: number | null;
    },
  ) => {
    const c = t.contributionsMinor === null ? null : Math.abs(t.contributionsMinor);
    return (
      <>
        {label}
        <td className={num}>{money(t.incomeMinor)}</td>
        {moved(money(c), 'in')}
        <td className={num}>{money(t.spendingMinor)}</td>
        {moved(money(c), 'out')}
        <td className={num}>{money(t.netMinor)}</td>
      </>
    );
  };
  return (
    <>
      <table className="w-full text-sm">
        <caption className="sr-only">Money in and out per period</caption>
        <thead>
          <tr className="text-xs text-muted">
            <th scope="col" className="py-2 pl-1 text-left font-medium">
              Period
            </th>
            <th scope="col" className={clsx(num, 'font-medium')}>
              In
            </th>
            {moved(contributionsLabel, 'in', true)}
            <th scope="col" className={clsx(num, 'font-medium')}>
              Out
            </th>
            {moved(contributionsLabel, 'out', true)}
            <th scope="col" className={clsx(num, 'font-medium')}>
              Net
            </th>
          </tr>
        </thead>
        <tbody>
          {[...periods].reverse().map((b) => (
            <tr
              key={b.start}
              className={clsx('border-t border-border', b.start === selected && 'bg-accent/10')}
            >
              {row(
                <th scope="row" className="py-1 text-left font-normal">
                  <button
                    type="button"
                    aria-pressed={b.start === selected}
                    onClick={() => onSelect(b.start)}
                    className="min-h-9 w-full rounded-sm px-1 text-left underline-offset-2 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {periodName(b, granularity, today)}
                    {b.partial ? (
                      <span className="block text-xs text-muted">{partialNote(b, today)}</span>
                    ) : null}
                  </button>
                </th>,
                b,
              )}
            </tr>
          ))}
        </tbody>
        {flow.averages.netMinor !== null && periods.length > 1 ? (
          <tfoot>
            <tr className="border-t border-border-strong text-muted">
              {row(
                <th scope="row" className="py-2 pl-1 text-left font-normal">
                  Average
                </th>,
                flow.averages,
              )}
            </tr>
          </tfoot>
        ) : null}
      </table>
      {periods.some((b) => b.partial) && periods.length > 1 ? (
        <p className="mt-2 text-xs text-muted">
          Averages leave out any {granularity} that isn’t whole.
        </p>
      ) : null}
    </>
  );
}

/** How many categories show before "Show all". */
const TOP = 8;

/** One period up close: what came in and what it went on, each opening its transactions (R6). */
function PeriodDetail({
  householdId,
  period,
  name,
  lens,
  contributionsLabel,
}: {
  householdId: string;
  period: CashFlowBucket;
  name: string;
  lens: Lens;
  contributionsLabel: string | null;
}) {
  const [all, setAll] = useState(false);
  const query = useQuery({
    ...cashFlowBreakdownQuery(householdId, lens, period.start, period.end),
    placeholderData: keepPreviousData,
  });
  const open = (flow: 'in' | 'out' | 'any', category?: string) => ({
    range: 'custom',
    from: period.start,
    to: period.end,
    flow,
    ...(lens !== 'all' ? { lens } : {}),
    ...(category ? { category } : {}),
  });
  const to = `/h/${householdId}/transactions`;
  const rows = query.data?.rows ?? [];
  const currency = query.data?.currency ?? 'USD';
  const income = rows
    .filter((r) => r.incomeMinor !== 0)
    .sort((a, b) => b.incomeMinor - a.incomeMinor);
  const spending = rows.filter((r) => r.spendingMinor !== 0);
  const shown = all ? spending : spending.slice(0, TOP);
  const total = (label: string, minor: number, flow: 'in' | 'out') => (
    <div className="flex items-center justify-between gap-3 text-sm font-semibold">
      <h3>{label}</h3>
      <Link
        to={to}
        search={open(flow)}
        className="inline-flex min-h-9 items-center hover:underline"
      >
        <Amount minor={minor} currency={currency} />
      </Link>
    </div>
  );
  const line = (r: (typeof rows)[number], minor: number, flow: 'in' | 'out') => (
    <li key={r.categoryId} className="border-t border-border first:border-0">
      <Link
        to={to}
        search={open(flow, r.categoryId ?? undefined)}
        className="flex min-h-9 items-center justify-between gap-3 py-1.5 text-sm hover:underline"
      >
        <span className="min-w-0 truncate">{r.name}</span>
        <Amount minor={minor} currency={currency} />
      </Link>
    </li>
  );
  return (
    <section aria-label={name} className="space-y-4">
      <h2 className="font-semibold">{name}</h2>
      {query.isPending ? (
        <LoadingRegion label="Loading what made it up">
          <Skeleton className="h-48" />
        </LoadingRegion>
      ) : query.isError ? (
        <Alert>Couldn’t load what made it up. Try again in a moment.</Alert>
      ) : (
        <div className={clsx('space-y-4', query.isPlaceholderData && 'opacity-60')}>
          <div>
            {total('Money in', period.incomeMinor ?? 0, 'in')}
            <ul>{income.map((r) => line(r, r.incomeMinor, 'in'))}</ul>
          </div>
          {contributionsLabel ? (
            <div className="flex min-h-9 items-center justify-between gap-3 text-sm font-semibold">
              <h3>{contributionsLabel}</h3>
              <Amount
                minor={period.contributionsMinor ?? 0}
                currency={currency}
                className="text-fg!"
              />
            </div>
          ) : null}
          <div>
            {total('Money out', -(period.spendingMinor ?? 0), 'out')}
            <ul>{shown.map((r) => line(r, -r.spendingMinor, 'out'))}</ul>
            {spending.length > TOP ? (
              <Button size="sm" variant="ghost" onPress={() => setAll(!all)}>
                {all ? 'Show fewer' : `Show all ${spending.length} categories`}
              </Button>
            ) : null}
          </div>
          <Link
            to={to}
            search={open('any')}
            className="inline-flex min-h-9 items-center text-sm font-medium text-accent-text underline"
          >
            See these transactions
          </Link>
        </div>
      )}
    </section>
  );
}
