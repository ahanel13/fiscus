// SPDX-License-Identifier: AGPL-3.0-or-later
import type { HouseholdMember, NetWorthReport } from '@fiscus/shared';
import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import {
  accountsQuery,
  householdQuery,
  membersQuery,
  netWorthReportQuery,
} from '../api/queries.js';
import { Amount } from '../components/Amount.js';
import { ExportButton, PrintHeading } from '../components/ExportDialog.js';
import { PageHeader } from '../components/PageHeader.js';
import {
  nameOfPeriod,
  partialNote,
  PeriodChart,
  periodName,
  useMoney,
} from '../components/PeriodChart.js';
import { ReportControls } from '../components/ReportControls.js';
import { ReportTabs } from '../components/ReportTabs.js';
import {
  Alert,
  Button,
  Card,
  DateText,
  LoadingRegion,
  Skeleton,
  useToday,
} from '../components/ui.js';
import { type Lens, lensVisible, parseLens } from '../lib/lens.js';
import { aboutReport } from '../lib/report-about.js';
import { netWorthSheet } from '../lib/report-sheets.js';
import { SMALL, useMediaQuery } from '../lib/media.js';
import {
  byOwner,
  byType,
  type Position,
  totalsOf,
  worthScale,
  yourPartOfOurs,
} from '../lib/net-worth-report.js';
import { formatSpan, granularityToAsk, rangeName, rangeParams } from '../lib/ranges.js';
import { useRange } from '../lib/use-range.js';
import { NothingToReport } from './reports.js';

/** Net worth over time, by type and by owner (#156, reports walkthrough §4, R9, R10). */
export function NetWorthReportPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const accounts = useQuery(accountsQuery(householdId, 'all'));
  const search = useSearch({ strict: false }) as { lens?: string };
  const showLens = lensVisible(household, members.length);
  const lens: Lens = showLens ? parseLens(search.lens) : 'all';
  const range = useRange(household, 'reports', 'last_6m');
  const params = rangeParams(range.selection, granularityToAsk(range.selection, range.granularity));
  // It has no comparison: the line already shows what came before.
  params.delete('compare');
  const query = useQuery({
    ...netWorthReportQuery(householdId, lens, params),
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
      <PageHeader title="Net worth" showLens={showLens} members={members} />
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 md:px-8">
        <ReportTabs householdId={householdId} />
        {accounts.isPending ? (
          <LoadingRegion label="Loading net worth">
            <Skeleton className="h-96" />
          </LoadingRegion>
        ) : accounts.data?.length === 0 ? (
          <NothingToReport householdId={householdId} />
        ) : (
          <>
            <PrintHeading what="Net worth" about={about} />
            <ReportControls
              state={range}
              answered={query.data?.range}
              compare={false}
              action={
                <ExportButton
                  householdId={householdId}
                  what="Net worth"
                  about={about}
                  isDisabled={!query.data || query.isPlaceholderData}
                  sheet={() =>
                    netWorthSheet(
                      query.data!,
                      (owner) =>
                        owner === 'shared'
                          ? 'Ours'
                          : (members.find((m) => m.id === owner)?.displayName ?? ''),
                      (p) => nameOfPeriod(p, query.data!.range.granularity ?? 'month', today),
                      totalsOf(query.data!),
                      ['Net worth', ...about],
                    )
                  }
                />
              }
            />
            {query.isPending ? (
              <LoadingRegion label="Loading net worth">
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
              <div
                aria-busy={query.isPlaceholderData}
                inert={query.isPlaceholderData}
                className={clsx('space-y-5', query.isPlaceholderData && 'opacity-60')}
              >
                <Report
                  report={query.data}
                  householdId={householdId}
                  members={members}
                  // By owner asks the same thing as the lens, so only where the lens is All.
                  owners={showLens && lens === 'all'}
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

function Report({
  report,
  householdId,
  members,
  owners,
  rangeLabel,
  onAllTime,
}: {
  report: NetWorthReport;
  householdId: string;
  members: HouseholdMember[];
  owners: boolean;
  rangeLabel: string;
  onAllTime: (() => void) | null;
}) {
  const search = useSearch({ strict: false }) as { period?: string };
  const navigate = useNavigate();
  const today = useToday();
  const money = useMoney(report.currency);
  const granularity = report.range.granularity ?? 'month';
  const totals = totalsOf(report);
  const first = totals.findIndex((v) => v !== null);
  const span = formatSpan(report.range.from, report.range.to);
  if (first === -1) {
    return (
      <Card className="space-y-3 text-sm">
        <h2 className="text-base font-semibold">No balances here</h2>
        <p className="text-muted">No account you can see has a balance in {span}.</p>
        {onAllTime ? (
          <Button size="sm" variant="secondary" onPress={onAllTime}>
            Show all time
          </Button>
        ) : null}
      </Card>
    );
  }
  const shown = report.periods.slice(first);
  const values = totals.slice(first).map((v) => v ?? 0);
  const at = Math.max(
    0,
    shown.findIndex((p) => p.start === search.period) === -1
      ? shown.length - 1
      : shown.findIndex((p) => p.start === search.period),
  );
  const period = shown[at]!;
  const index = first + at;
  const before = report.accounts.reduce((s, a) => s + (a.beforeMinor ?? 0), 0);
  const change = values[at]! - (at > 0 ? values[at - 1]! : first > 0 ? 0 : before);
  const rangeChange = values.at(-1)! - before;
  const scale = worthScale(values);
  const added = report.accounts
    .filter((a) => a.addedOn !== null)
    .sort((a, b) => a.addedOn!.localeCompare(b.addedOn!));
  const name = periodName(period, granularity, today);
  const you = members.find((m) => m.isYou);
  const mine = owners
    ? report.accounts
        .filter((a) => a.owner === you?.id)
        .reduce((s, a) => s + (a.valuesMinor[index] ?? 0), 0)
    : 0;
  const part = yourPartOfOurs(report.accounts, index);
  return (
    <>
      <Card className="space-y-4">
        <section aria-label="This period">
          <h2 className="font-semibold">{period.end >= today ? 'Now' : <>End of {name}</>}</h2>
          <p className="mt-2 text-sm text-muted">Net worth, visible to you</p>
          <Amount
            minor={values[at]!}
            currency={report.currency}
            kind="balance"
            className="text-3xl font-semibold tracking-tight"
          />
          <p className="text-sm text-muted">
            <Signed minor={change} currency={report.currency} /> in {name}
            {period.partial ? ` ${partialNote(period, today)}` : ''}
          </p>
        </section>
        <section
          aria-label="The whole range"
          className="space-y-1 border-t border-border pt-4 text-xs text-muted"
        >
          <h3>
            <span className="font-medium text-fg">{rangeLabel}</span>
            {rangeLabel === span ? '' : ` · ${span}`}
          </h3>
          <p className="text-sm">
            <Signed
              minor={rangeChange}
              currency={report.currency}
              className="font-medium text-fg"
            />
          </p>
        </section>
      </Card>
      <Card>
        <PeriodChart
          periods={shown}
          granularity={granularity}
          currency={report.currency}
          scale={scale}
          selected={period.start}
          onSelect={(start) =>
            void navigate({
              to: '.',
              search: (prev: Record<string, unknown>) => ({ ...prev, period: start }),
              replace: true,
              resetScroll: false,
            })
          }
          label="Net worth by period"
          describe={(p) =>
            `${periodName(p, granularity, today)}${p.partial ? `, ${partialNote(p, today)}` : ''}, ${money(values[shown.indexOf(p)]!)}`
          }
          bars={() => null}
          overlay={(center) => {
            const line = values.map((v, i) => `${center(i)},${scale.y(v)}`).join(' ');
            return (
              <>
                <svg
                  aria-hidden
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 size-full overflow-visible text-accent"
                >
                  <polygon
                    points={`${center(0)},100 ${line} ${center(values.length - 1)},100`}
                    fill="currentColor"
                    opacity={0.12}
                  />
                  <polyline
                    points={line}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                {values.length <= 24 || shown.length === 1
                  ? values.map((v, i) => (
                      <span
                        key={shown[i]!.start}
                        aria-hidden
                        className="pointer-events-none absolute size-2 -translate-1/2 rounded-full border-2 border-accent bg-surface"
                        style={{ left: `${center(i)}%`, top: `${scale.y(v)}%` }}
                      />
                    ))
                  : null}
              </>
            );
          }}
          legend={null}
        />
        {added.length ? (
          <details className="mt-3 text-xs text-muted">
            <summary className="min-h-6 cursor-pointer">
              {added.length} {added.length === 1 ? 'account starts' : 'accounts start'} inside this
              range, which moves the line without money being made or lost
            </summary>
            <ul className="mt-1 space-y-0.5 pl-4">
              {added.map((a) => (
                <li key={a.id}>
                  {a.name}: <DateText value={a.addedOn!} format="date" />
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </Card>
      <Card>
        <Positions
          title="By type"
          lines={byType(report.accounts, index)}
          total={values[at]!}
          change={change}
          rangeChange={rangeChange}
          periodLabel={name}
          rangeLabel={rangeLabel}
          householdId={householdId}
          currency={report.currency}
        />
      </Card>
      {owners ? (
        <Card>
          <Positions
            title="By owner"
            lines={byOwner(report.accounts, index, members)}
            total={values[at]!}
            change={change}
            rangeChange={rangeChange}
            periodLabel={name}
            rangeLabel={rangeLabel}
            householdId={householdId}
            currency={report.currency}
          />
          {part !== 0 ? (
            <p className="mt-3 text-xs text-muted">
              Your part of what’s ours is{' '}
              <Amount minor={part} currency={report.currency} kind="liability" />, so{' '}
              <span className="font-medium text-fg">Mine</span> comes to{' '}
              <Amount minor={mine + part} currency={report.currency} kind="liability" />.
            </p>
          ) : null}
        </Card>
      ) : null}
      {report.unconverted.length ? (
        <p className="text-xs text-muted">
          Not included yet:{' '}
          {report.unconverted
            .map(
              (u) => `${u.accounts} ${u.accounts === 1 ? 'account' : 'accounts'} in ${u.currency}`,
            )
            .join(', ')}
          .
        </p>
      ) : null}
    </>
  );
}

/** A change, with its sign: up isn't always good, nor down bad (paying for a car). */
function Signed({
  minor,
  currency,
  whole,
  className,
}: {
  minor: number;
  currency: string;
  whole?: boolean;
  className?: string;
}) {
  return (
    <span className={className}>
      {minor > 0 ? '+' : ''}
      <Amount minor={minor} currency={currency} kind="liability" whole={whole} />
    </span>
  );
}

/** Worth at the end of the open period, its change, and the range's. A line opens to accounts. */
function Positions({
  title,
  lines,
  total,
  change,
  rangeChange,
  periodLabel,
  rangeLabel,
  householdId,
  currency,
}: {
  title: string;
  lines: Position[];
  total: number;
  change: number;
  rangeChange: number;
  periodLabel: string;
  rangeLabel: string;
  householdId: string;
  currency: string;
}) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const wide = useMediaQuery(SMALL);
  const num = 'py-2 pl-3 text-right last:pr-1';
  const cells = (value: number | null, inPeriod: number, inRange: number) => (
    <>
      <td className={num}>
        {value === null ? (
          '—'
        ) : (
          <Amount minor={value} currency={currency} kind="liability" whole={!wide} />
        )}
      </td>
      <td className={clsx(num, 'text-muted max-sm:hidden')}>
        <Signed minor={inPeriod} currency={currency} />
      </td>
      <td className={clsx(num, 'text-muted')}>
        <Signed minor={inRange} currency={currency} whole={!wide} />
      </td>
    </>
  );
  return (
    <table className="w-full table-fixed text-sm">
      <caption className="mb-1 text-left font-semibold">{title}</caption>
      <thead>
        <tr className="text-xs text-muted">
          <th scope="col" className="py-2 text-left font-medium">
            <span className="sr-only">Name</span>
          </th>
          <th scope="col" className={clsx(num, 'w-26 font-medium sm:w-36')}>
            Worth
          </th>
          <th scope="col" className={clsx(num, 'w-36 font-medium max-sm:hidden')}>
            Change in {periodLabel}
          </th>
          <th scope="col" className={clsx(num, 'w-26 font-medium sm:w-36')}>
            Change, {rangeLabel[0]!.toLowerCase() + rangeLabel.slice(1)}
          </th>
        </tr>
      </thead>
      <tbody>
        {lines.flatMap((l) => {
          const isOpen = opened.has(l.id);
          return [
            <tr key={l.id} className="border-t border-border">
              <th scope="row" className="py-1 text-left font-normal">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setOpened((s) => {
                      const next = new Set(s);
                      if (!next.delete(l.id)) next.add(l.id);
                      return next;
                    })
                  }
                  className="flex min-h-9 w-full items-center gap-1.5 rounded-sm text-left outline-none hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <ChevronRight
                    aria-hidden
                    className={clsx(
                      'size-4 shrink-0 text-muted transition-transform',
                      isOpen && 'rotate-90',
                    )}
                  />
                  <span className="min-w-0 break-words">{l.name}</span>
                </button>
              </th>
              {cells(l.valueMinor, l.changeMinor, l.rangeChangeMinor)}
            </tr>,
            ...(isOpen
              ? l.children.map((c) => (
                  <tr key={`${l.id}:${c.id}`} className="border-t border-border">
                    <th scope="row" className="py-1 pl-7 text-left font-normal">
                      <Link
                        to={`/h/${householdId}/accounts/${c.id}`}
                        className="flex min-h-9 items-center break-words hover:underline"
                      >
                        {c.name}
                      </Link>
                    </th>
                    {cells(c.valueMinor, c.changeMinor, c.rangeChangeMinor)}
                  </tr>
                ))
              : []),
          ];
        })}
      </tbody>
      <tfoot>
        <tr className="border-t border-border-strong font-medium">
          <th scope="row" className="py-2 pl-5.5 text-left font-medium">
            Net worth
          </th>
          {cells(total, change, rangeChange)}
        </tr>
      </tfoot>
    </table>
  );
}
