// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FlowReport, FlowReportBy } from '@fiscus/shared';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';
import {
  accountsQuery,
  categoriesQuery,
  flowReportQuery,
  householdQuery,
  membersQuery,
  tagsQuery,
} from '../api/queries.js';
import { Amount } from '../components/Amount.js';
import { ExportButton, PrintHeading } from '../components/ExportDialog.js';
import { PageHeader } from '../components/PageHeader.js';
import {
  hatch,
  nameOfPeriod,
  partialNote,
  PeriodChart,
  periodName,
  useMoney,
} from '../components/PeriodChart.js';
import { PeriodPicker, useReportView, ViewToggle } from '../components/ReportView.js';
import { type Tile, Treemap } from '../components/Treemap.js';
import { ReportControls } from '../components/ReportControls.js';
import { ReportFilters, useReportFilters } from '../components/ReportFilters.js';
import { ReportTabs } from '../components/ReportTabs.js';
import {
  Alert,
  Button,
  Card,
  LoadingRegion,
  Select,
  SelectItem,
  Skeleton,
  useToday,
} from '../components/ui.js';
import {
  at,
  COLORED,
  colorOf,
  type Line,
  linesOf,
  reportScale,
  stackOf,
} from '../lib/flow-report.js';
import { type Lens, lensVisible, parseLens } from '../lib/lens.js';
import { aboutReport } from '../lib/report-about.js';
import { flowSheet } from '../lib/report-sheets.js';
import { SMALL, useMediaQuery } from '../lib/media.js';
import {
  formatSpan,
  customRange,
  granularityToAsk,
  rangeName,
  rangeParams,
} from '../lib/ranges.js';
import { useRange } from '../lib/use-range.js';
import { NothingToReport } from './reports.js';

// The Spending and Income reports (#158, reports walkthrough §2): one side of cash flow, broken down
// by category, merchant, tag or who it's for. The numbers are the open period's, as in cash flow.

const BY: { value: FlowReportBy; label: string }[] = [
  { value: 'category', label: 'Category' },
  { value: 'merchant', label: 'Merchant' },
  { value: 'tag', label: 'Tag' },
  { value: 'person', label: 'Who it’s for' },
];
const parseBy = (v: unknown, people: boolean): FlowReportBy =>
  v === 'merchant' || v === 'tag' || (v === 'person' && people) ? v : 'category';

export function FlowReportPage({ side }: { side: 'in' | 'out' }) {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const accounts = useQuery(accountsQuery(householdId, 'all'));
  const search = useSearch({ strict: false }) as { lens?: string; by?: string };
  const navigate = useNavigate();
  const showLens = lensVisible(household, members.length);
  const lens: Lens = showLens ? parseLens(search.lens) : 'all';
  // Who it's for is a question only where the answer isn't the lens itself.
  const people = showLens && lens === 'all';
  const by = parseBy(search.by, people);
  const range = useRange(household, 'reports', 'last_6m');
  const filters = useReportFilters();
  const params = rangeParams(range.selection, granularityToAsk(range.selection, range.granularity));
  params.set('side', side);
  params.set('by', by);
  for (const [k, v] of Object.entries(filters.values)) if (v.length) params.set(k, v.join(','));
  const query = useQuery({
    ...flowReportQuery(householdId, lens, params),
    // The last numbers stay while the next load, but never another breakdown's: its categories
    // would show as merchants.
    placeholderData: (prev, last) =>
      last && new URLSearchParams(last.queryKey[4].params).get('by') === by ? prev : undefined,
  });
  const title = side === 'out' ? 'Spending' : 'Income';
  const you = members.find((m) => m.isYou)?.id;
  const personName = (id: string) => {
    const m = members.find((x) => x.id === id);
    return m ? (m.isYou ? 'Mine' : m.displayName) : null;
  };
  // Income is one group: its categories stand on their own.
  const rows = query.data?.rows ?? [];
  const lines = linesOf(
    side === 'in' ? rows.map((x) => ({ ...x, group: null })) : rows,
    by,
    personName,
  ).map((l) => (l.open?.lens === `member:${you}` ? { ...l, open: { lens: 'me' } } : l));
  const today = useToday();
  const categories = useQuery(categoriesQuery(householdId)).data ?? [];
  const tags = useQuery(tagsQuery(householdId)).data ?? [];
  const named = [...(accounts.data ?? []), ...categories.flatMap((g) => g.categories), ...tags] as {
    id: string;
    name: string;
  }[];
  const rangeLabel = rangeName(range.selection, query.data?.range.partial ?? false);
  const about = aboutReport({
    household,
    members,
    lens,
    showLens,
    rangeLabel,
    range: query.data?.range,
    narrowed: Object.values(filters.values)
      .flat()
      .map((id) => named.find((x) => x.id === id)?.name ?? 'a filter'),
    today,
  });

  return (
    <>
      <PageHeader title={title} showLens={showLens} members={members} />
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 md:px-8">
        <ReportTabs householdId={householdId} />
        {accounts.isPending ? (
          <LoadingRegion label={`Loading ${title.toLowerCase()}`}>
            <Skeleton className="h-96" />
          </LoadingRegion>
        ) : accounts.data?.length === 0 ? (
          <NothingToReport householdId={householdId} />
        ) : (
          <>
            <PrintHeading what={title} about={about} />
            <ReportControls
              state={range}
              answered={query.data?.range}
              action={
                <ExportButton
                  householdId={householdId}
                  what={title}
                  about={about}
                  isDisabled={!query.data || query.isPlaceholderData}
                  sheet={() =>
                    flowSheet(
                      query.data!,
                      title,
                      by,
                      lines,
                      (b) => nameOfPeriod(b, query.data!.range.granularity ?? 'month', today),
                      [title, ...about],
                    )
                  }
                  filters={{
                    lens,
                    flow: side,
                    range: customRange(query.data?.range),
                    ...filters.values,
                  }}
                />
              }
            />
            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              <Select
                aria-label="Break down by"
                value={by}
                onChange={(v) =>
                  v &&
                  void navigate({
                    to: '.',
                    replace: true,
                    resetScroll: false,
                    search: (prev: Record<string, unknown>) => ({ ...prev, by: String(v) }),
                  })
                }
                triggerClassName="min-w-44"
              >
                {BY.filter((b) => b.value !== 'person' || people).map((b) => (
                  <SelectItem key={b.value} id={b.value} textValue={`By ${b.label.toLowerCase()}`}>
                    By {b.label.toLowerCase()}
                  </SelectItem>
                ))}
              </Select>
              <ReportFilters householdId={householdId} lens={lens} side={side} filters={filters} />
            </div>
            {query.isPending ? (
              <LoadingRegion label={`Loading ${title.toLowerCase()}`}>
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
              // The old numbers stay, dimmed, until the new ones are here.
              <div
                aria-busy={query.isPlaceholderData}
                // Not to be opened either: the links are already the new range's.
                inert={query.isPlaceholderData}
                className={clsx('space-y-5', query.isPlaceholderData && 'opacity-60')}
              >
                <Report
                  key={by}
                  report={query.data}
                  side={side}
                  by={by}
                  lines={lines}
                  rangeLabel={rangeLabel}
                  onAllTime={
                    range.selection.range === 'all_time' ? null : () => range.setRange('all_time')
                  }
                  merchants={(category) => {
                    const p = new URLSearchParams(params);
                    p.set('by', 'merchant');
                    p.set('categories', category);
                    p.delete('compare');
                    return flowReportQuery(householdId, lens, p);
                  }}
                  link={{
                    to: `/h/${householdId}/transactions`,
                    search: {
                      flow: side,
                      ...(lens !== 'all' ? { lens } : {}),
                      ...(filters.values.accounts.length
                        ? { accounts: filters.values.accounts.join(',') }
                        : {}),
                      ...(filters.values.categories.length
                        ? { category: filters.values.categories.join(',') }
                        : {}),
                      ...(filters.values.tags.length ? { tag: filters.values.tags.join(',') } : {}),
                    },
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

interface Opening {
  to: string;
  /** The report's own filters, which a row's are added to. */
  search: Record<string, string>;
}

function Report({
  report,
  side,
  by,
  lines,
  rangeLabel,
  onAllTime,
  link,
  merchants,
}: {
  report: FlowReport;
  side: 'in' | 'out';
  by: FlowReportBy;
  lines: Line[];
  rangeLabel: string;
  onAllTime: (() => void) | null;
  link: Opening;
  /** A category's merchants, asked for when the treemap goes into it. */
  merchants: MerchantsOf;
}) {
  const search = useSearch({ strict: false }) as { period?: string };
  const navigate = useNavigate();
  const [view, setView] = useReportView('treemap');
  const today = useToday();
  const money = useMoney(report.currency);
  const granularity = report.range.granularity ?? 'month';
  const first = report.buckets.findIndex((b) => b.amountMinor !== null);
  const span = formatSpan(report.range.from, report.range.to);
  if (first === -1) {
    return (
      <Card className="space-y-3 text-sm">
        <h2 className="text-base font-semibold">
          {side === 'out' ? 'No spending' : 'No income'} here
        </h2>
        <p className="text-muted">Nothing in {span} matches.</p>
        {onAllTime ? (
          <Button size="sm" variant="secondary" onPress={onAllTime}>
            Show all time
          </Button>
        ) : null}
      </Card>
    );
  }
  const shown = report.buckets.slice(first);
  // The current one; by day, the latest with money in it, as banks run a day behind.
  const latest =
    granularity === 'day' ? shown.findLast((b) => (b.amountMinor ?? 0) !== 0) : undefined;
  const period = shown.find((b) => b.start === search.period) ?? latest ?? shown.at(-1)!;
  const index = report.buckets.indexOf(period);
  const select = (start: string) =>
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, period: start }),
      replace: true,
      resetScroll: false,
    });
  const name = `${periodName(period, granularity, today)}${period.partial ? ` ${partialNote(period, today)}` : ''}`;
  // A purchase with two tags is in both: stacking them would draw more than was spent.
  const stacks = shown.map((b, i) =>
    by === 'tag'
      ? b.amountMinor
        ? [{ color: colorOf(0), from: 0, to: b.amountMinor }]
        : []
      : stackOf(lines, first + i),
  );
  const scale = reportScale(stacks);
  const { totals } = report;
  const change =
    totals.beforeMinor === null ? null : (
      <Change now={totals.amountMinor} before={totals.beforeMinor} currency={report.currency} />
    );
  const open = (extra: Record<string, string>, from: string, to: string) => ({
    ...link.search,
    ...extra,
    range: 'custom',
    from,
    to,
  });
  return (
    <>
      <Card className="space-y-4">
        <section aria-label="This period">
          <h2 className="font-semibold">{name}</h2>
          <p className="mt-2 text-sm text-muted">{side === 'out' ? 'Spent' : 'Came in'}</p>
          <Link
            to={link.to}
            search={open({}, period.start, period.end)}
            className="inline-flex min-h-9 items-center hover:underline"
          >
            <Amount
              minor={period.amountMinor ?? 0}
              currency={report.currency}
              kind="liability"
              className="text-2xl font-semibold"
            />
          </Link>
          {totals.averageMinor !== null ? (
            <p className="text-xs text-muted">
              Average{' '}
              <Amount minor={totals.averageMinor} currency={report.currency} kind="liability" /> a{' '}
              {granularity}
            </p>
          ) : null}
        </section>
        <section
          aria-label="The whole range"
          className="space-y-1 border-t border-border pt-4 text-xs text-muted"
        >
          <h3>
            <span className="font-medium text-fg">{rangeLabel}</span>
            {rangeLabel === span ? '' : ` · ${span}`}
          </h3>
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <Amount
              minor={totals.amountMinor}
              currency={report.currency}
              kind="liability"
              className="font-medium text-fg"
            />
            {report.range.comparison ? (
              <span className="text-xs">
                {change} {totals.amountMinor === totals.beforeMinor ? 'as' : 'than'}{' '}
                {formatSpan(report.range.comparison.from, report.range.comparison.to)}
              </span>
            ) : null}
          </p>
          {report.fromGoalsMinor > 0 ? (
            <p>
              Includes{' '}
              <Amount minor={report.fromGoalsMinor} currency={report.currency} kind="liability" />{' '}
              paid from goals, which budgets leave out.
            </p>
          ) : null}
        </section>
      </Card>
      <Card className="space-y-4">
        {/* Tags overlap, so they don't make a whole to divide (R7). */}
        {by === 'tag' ? null : (
          <div className="flex min-h-9 flex-wrap items-center gap-3 print:hidden">
            <ViewToggle
              view={view}
              onChange={setView}
              other={{ value: 'treemap', label: 'Treemap' }}
            />
            {view === 'treemap' ? (
              <PeriodPicker periods={shown} selected={period.start} name={name} onSelect={select} />
            ) : null}
          </div>
        )}
        {view === 'treemap' && by !== 'tag' ? (
          <PeriodTreemap
            lines={lines}
            index={index}
            title={side === 'out' ? 'Spending' : 'Income'}
            name={name}
            currency={report.currency}
            merchants={merchants}
            link={(extra) => ({ to: link.to, search: open(extra, period.start, period.end) })}
          />
        ) : (
          <PeriodChart
            periods={shown}
            granularity={granularity}
            currency={report.currency}
            scale={scale}
            selected={period.start}
            onSelect={select}
            label={`${side === 'out' ? 'Spending' : 'Income'} by period`}
            describe={(b) =>
              `${periodName(b, granularity, today)}${b.partial ? `, ${partialNote(b, today)}` : ''}, ${money(b.amountMinor ?? 0)}`
            }
            bars={(b) => (
              <span className="absolute inset-y-0 left-1/2 w-3/5 max-w-16 -translate-x-1/2">
                {stacks[shown.indexOf(b)]!.map((s) => (
                  <span
                    key={s.color}
                    className={clsx('absolute inset-x-0', b.partial && 'opacity-70')}
                    style={{
                      top: `${Math.min(scale.y(s.from), scale.y(s.to))}%`,
                      height: `${Math.abs(scale.y(s.from) - scale.y(s.to))}%`,
                      backgroundColor: s.color,
                      ...(b.partial ? hatch : {}),
                    }}
                  />
                ))}
              </span>
            )}
            legend={
              by === 'tag'
                ? []
                : [
                    ...lines.slice(0, COLORED).map((l, i) => [l.name, colorOf(i)] as const),
                    ...(lines.length > COLORED
                      ? [['Everything else', colorOf(COLORED)] as const]
                      : []),
                  ].map(([label, color]) => (
                    <span key={label} className="flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className="size-2.5 rounded-[3px]"
                        style={{ backgroundColor: color }}
                      />
                      {label}
                    </span>
                  ))
            }
          />
        )}
      </Card>
      <Card>
        <Breakdown
          lines={lines}
          index={index}
          by={by}
          periodLabel={name}
          rangeLabel={rangeLabel}
          currency={report.currency}
          compared={report.range.comparison !== null && report.range.comparison !== undefined}
          linkTo={link.to}
          inPeriod={(extra) => open(extra, period.start, period.end)}
          inRange={(extra) => open(extra, report.range.from, report.range.to)}
        />
        {report.severalTags ? (
          <p className="mt-3 text-xs text-muted">
            <Amount
              minor={report.severalTags.amountMinor}
              currency={report.currency}
              kind="liability"
            />{' '}
            has more than one tag and counts under each, so these come to more than the total.
          </p>
        ) : null}
      </Card>
      <p className="text-xs text-muted">
        Counts what’s visible to you.
        {report.unconverted.length
          ? ` Not included yet: ${report.unconverted
              .map(
                (u) =>
                  `${u.transactions.toLocaleString()} ${u.transactions === 1 ? 'transaction' : 'transactions'} in ${u.currency}`,
              )
              .join(', ')}.`
          : ''}
      </p>
    </>
  );
}

type MerchantsOf = (category: string) => ReturnType<typeof flowReportQuery>;

/**
 * One period as a treemap (#160): every category in its group's color; opening one goes into its
 * group, then into the category's merchants, then to the transactions. By merchant or person
 * there's one level. Where it's gone to is in the URL.
 */
function PeriodTreemap({
  lines,
  index,
  title,
  name,
  currency,
  merchants,
  link,
}: {
  lines: Line[];
  index: number;
  title: string;
  name: string;
  currency: string;
  merchants: MerchantsOf;
  link: (extra: Record<string, string>) => { to: string; search: Record<string, string> };
}) {
  const search = useSearch({ strict: false }) as { zoom?: string };
  const navigate = useNavigate();
  const zoomTo = (id: string | null) =>
    void navigate({
      to: '.',
      resetScroll: false,
      search: (prev: Record<string, unknown>) => {
        const { zoom: _, ...rest } = prev;
        return id ? { ...rest, zoom: id } : rest;
      },
    });
  const colors = new Map(
    lines.flatMap((l, i) => [l, ...l.children].map((x) => [x.id, colorOf(i)] as const)),
  );
  const group = lines.find(
    (l) => l.id === search.zoom || l.children.some((c) => c.id === search.zoom),
  );
  const category = [...lines, ...lines.flatMap((l) => l.children)].find(
    (l) => l.id === search.zoom && l.id.startsWith('category:'),
  );
  const query = useQuery({
    ...merchants(category?.open?.category ?? ''),
    enabled: category !== undefined,
  });
  const color = (id: string) => colors.get(id) ?? colorOf(0);
  const tile = (l: Line): Tile => ({
    id: l.id,
    name: l.name,
    minor: at(l, index),
    color: color(l.id),
    ...(l.id.startsWith('category:')
      ? { onOpen: () => zoomTo(l.id) }
      : l.open
        ? { link: link(l.open) }
        : {}),
  });
  const tiles: Tile[] = category
    ? linesOf(query.data?.rows ?? [], 'merchant').map((l) => ({
        ...tile(l),
        color: color(category.id),
        ...(l.open ? { link: link({ ...category.open, ...l.open }) } : {}),
      }))
    : group
      ? group.children.map(tile)
      : lines.flatMap((l) =>
          l.children.length ? l.children.map((c) => ({ ...tile(c), group: l.id })) : [tile(l)],
        );
  // From everything, a category opens its group first, when that has more than one.
  if (!search.zoom) {
    for (const l of lines) {
      if (l.children.length < 2) continue;
      for (const t of tiles) {
        if (l.children.some((c) => c.id === t.id)) t.onOpen = () => zoomTo(l.id);
      }
    }
  }
  const trail = [
    { id: null, name: title },
    ...(group && group.children.length > 0 ? [{ id: group.id, name: group.name }] : []),
    ...(category ? [{ id: category.id, name: category.name }] : []),
  ];
  return (
    <div className="space-y-3">
      {trail.length > 1 ? (
        <nav aria-label="Treemap" className="flex flex-wrap items-center gap-1 text-sm">
          {trail.map((t, i) =>
            i === trail.length - 1 ? (
              <span key={t.name} aria-current="true" className="font-medium">
                {t.name}
              </span>
            ) : (
              <Fragment key={t.name}>
                <button
                  type="button"
                  onClick={() => zoomTo(t.id)}
                  className="min-h-6 rounded-sm text-accent-text underline outline-none focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {t.name}
                </button>
                <ChevronRight aria-hidden className="size-4 text-muted" />
              </Fragment>
            ),
          )}
        </nav>
      ) : null}
      {category && query.isPending ? (
        <LoadingRegion label="Loading its merchants">
          <Skeleton className="h-[420px]" />
        </LoadingRegion>
      ) : category && query.isError ? (
        <Alert>Couldn’t load its merchants. Try again in a moment.</Alert>
      ) : (
        <Treemap
          tiles={tiles}
          currency={currency}
          label={`${trail.at(-1)!.name}, ${name}, by size`}
        />
      )}
      {category ? (
        <p className="text-xs text-muted">Each opens its transactions.</p>
      ) : tiles.some((t) => t.minor < 0) ? (
        <p className="text-xs text-muted">
          What came back more than was spent isn’t drawn; it’s in the table below.
        </p>
      ) : null}
    </div>
  );
}

/** "$45.00 more": in money, and neither good nor bad (reports walkthrough R8). */
function Change({ now, before, currency }: { now: number; before: number; currency: string }) {
  if (now === before) return <>the same</>;
  return (
    <>
      <Amount minor={Math.abs(now - before)} currency={currency} kind="liability" />{' '}
      {now > before ? 'more' : 'less'}
    </>
  );
}

/** How many lines show before "Show all". */
const TOP = 15;

/** The lines, by the open period, with the range beside it. A group opens to its categories. */
function Breakdown({
  lines,
  index,
  by,
  periodLabel,
  rangeLabel,
  currency,
  compared,
  linkTo,
  inPeriod,
  inRange,
}: {
  lines: Line[];
  index: number;
  by: FlowReportBy;
  periodLabel: string;
  rangeLabel: string;
  currency: string;
  compared: boolean;
  linkTo: string;
  inPeriod: (extra: Record<string, string>) => Record<string, string>;
  inRange: (extra: Record<string, string>) => Record<string, string>;
}) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const wide = useMediaQuery(SMALL);
  // Colors are the range's order, so a line keeps its color whichever period is open.
  const colors = new Map(lines.map((l, i) => [l.id, by === 'tag' ? colorOf(0) : colorOf(i)]));
  const sorted = [...lines].sort(
    (a, b) => at(b, index) - at(a, index) || b.amountMinor - a.amountMinor,
  );
  const shown = all ? sorted : sorted.slice(0, TOP);
  // In line with the names of lines that open.
  const indent = lines.some((l) => l.children.length > 0);
  const max = Math.max(1, ...lines.map((l) => at(l, index)));
  const num = 'py-2 pl-3 text-right align-top last:pr-1';
  const amount = (l: Line, minor: number, search: Record<string, string>, strong = false) => {
    const text = (
      <Amount
        minor={minor}
        currency={currency}
        kind="liability"
        whole={!wide}
        className={strong ? 'font-medium' : 'text-muted'}
      />
    );
    return l.open ? (
      <Link
        to={linkTo}
        search={search}
        className="inline-flex min-h-6 items-center hover:underline"
      >
        {text}
      </Link>
    ) : (
      text
    );
  };
  const row = (l: Line, child: boolean, color: string) => {
    const isOpen = opened.has(l.id);
    const now = at(l, index);
    return (
      <tr key={l.id} className="border-t border-border">
        <th scope="row" className={clsx('py-2 text-left font-normal', child && 'pl-7')}>
          {l.children.length ? (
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
              className="flex min-h-6 w-full items-center gap-1.5 rounded-sm text-left outline-none hover:underline focus-visible:outline-2 focus-visible:outline-accent"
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
          ) : (
            <span className={clsx('flex min-h-6 items-center', indent && !child && 'pl-5.5')}>
              <span className="min-w-0 break-words">{l.name}</span>
            </span>
          )}
          <span aria-hidden className="mt-1.5 block h-1.5 rounded-full bg-surface-2">
            <span
              className="block h-full rounded-full"
              style={{
                width: `${Math.max(0, (now / max) * 100)}%`,
                backgroundColor: color,
                opacity: child ? 0.6 : 1,
              }}
            />
          </span>
        </th>
        <td className={num}>{amount(l, now, inPeriod(l.open ?? {}), true)}</td>
        <td className={clsx(num, 'text-muted max-sm:hidden')}>
          {l.averageMinor === null ? (
            '—'
          ) : (
            <span className="inline-flex min-h-6 items-center">
              <Amount minor={l.averageMinor} currency={currency} kind="liability" />
            </span>
          )}
        </td>
        <td className={num}>
          {amount(l, l.amountMinor, inRange(l.open ?? {}))}
          {compared && l.beforeMinor !== null ? (
            <span className="block text-xs text-muted">
              {l.beforeMinor === 0 ? (
                'new'
              ) : (
                <Change now={l.amountMinor} before={l.beforeMinor} currency={currency} />
              )}
            </span>
          ) : null}
        </td>
      </tr>
    );
  };
  return (
    <>
      <table className="w-full table-fixed text-sm">
        <caption className="sr-only">
          By {by === 'person' ? 'who it’s for' : by}: {periodLabel}, and {rangeLabel}
        </caption>
        <thead>
          <tr className="text-xs text-muted">
            <th scope="col" className="py-2 text-left font-medium">
              {BY.find((b) => b.value === by)!.label}
            </th>
            <th scope="col" className={clsx(num, 'w-24 font-medium sm:w-32')}>
              {periodLabel}
            </th>
            <th scope="col" className={clsx(num, 'w-28 font-medium max-sm:hidden')}>
              Average
            </th>
            <th scope="col" className={clsx(num, 'w-24 font-medium sm:w-36')}>
              {rangeLabel}
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.flatMap((l) => {
            const color = colors.get(l.id)!;
            return [
              row(l, false, color),
              ...(opened.has(l.id)
                ? [...l.children]
                    .sort((a, b) => at(b, index) - at(a, index) || b.amountMinor - a.amountMinor)
                    .map((c) => row(c, true, color))
                : []),
            ];
          })}
        </tbody>
      </table>
      {sorted.length > TOP ? (
        <Button size="sm" variant="ghost" className="mt-2" onPress={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${sorted.length}`}
        </Button>
      ) : null}
    </>
  );
}
