// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  CashFlow,
  CashFlowBucket,
  CashFlowTotals,
  Granularity,
  HouseholdMember,
} from '@fiscus/shared';
import { clsx } from 'clsx';
import { Fragment } from 'react';
import type { Lens } from '../lib/lens.js';
import { formatSpan } from '../lib/ranges.js';
import { Amount } from './Amount.js';
import { partialNote, periodName } from './CashFlowChart.js';
import { useToday } from './ui.js';

/**
 * Money moved between own and joint accounts, on a line of its own (reports walkthrough R4), when
 * there's any. Under one person's lens it left for Ours, so it follows money out; under Ours it
 * came in.
 */
export function contributionLine(flow: CashFlow, lens: Lens) {
  const any =
    flow.buckets.some((b) => (b.contributionsMinor ?? 0) !== 0) ||
    (flow.comparison?.contributionsMinor ?? 0) !== 0;
  const toOurs = any && lens !== 'shared';
  return { label: any ? (toOurs ? 'To Ours' : 'Contributions') : null, toOurs };
}

const pct = (now: number, before: number) =>
  before === 0 ? null : Math.round(((now - before) / Math.abs(before)) * 100);

function Delta({
  now,
  before,
  lessIsBetter,
}: {
  now: number;
  before: number;
  lessIsBetter?: boolean;
}) {
  const p = pct(now, before);
  if (p === null) return null;
  const better = lessIsBetter ? p < 0 : p > 0;
  return (
    <span
      className={clsx('text-xs', p === 0 ? 'text-muted' : better ? 'text-positive' : 'text-muted')}
    >
      {p === 0 ? 'Same as before' : `${Math.abs(p)}% ${p > 0 ? 'more' : 'less'} than before`}
    </span>
  );
}

interface Total {
  key: 'income' | 'contributions' | 'spending' | 'net';
  label: string;
  minor: number;
  kind: 'flow' | 'balance' | 'liability';
  /** What a comparison goes by: a size, whichever way the money went. */
  now: number;
  before?: number;
  lessIsBetter?: boolean;
}

type Amounts = { [K in keyof CashFlowTotals]: number | null };

/** Money in, out and net, with contributions beside whichever way they went (R4). */
function totalsOf(
  t: Amounts,
  before: CashFlowTotals | null,
  { label: contributed, toOurs }: ReturnType<typeof contributionLine>,
): Total[] {
  const moved: Total[] = contributed
    ? [
        {
          key: 'contributions',
          label: contributed,
          minor: t.contributionsMinor ?? 0,
          kind: toOurs ? 'flow' : 'balance',
          now: Math.abs(t.contributionsMinor ?? 0),
          before: before ? Math.abs(before.contributionsMinor) : undefined,
        },
      ]
    : [];
  return [
    {
      key: 'income',
      label: 'Money in',
      minor: t.incomeMinor ?? 0,
      kind: 'flow',
      now: t.incomeMinor ?? 0,
      before: before?.incomeMinor,
    },
    ...(toOurs ? [] : moved),
    {
      key: 'spending',
      label: 'Money out',
      minor: -(t.spendingMinor ?? 0),
      kind: 'flow',
      now: t.spendingMinor ?? 0,
      before: before?.spendingMinor,
      lessIsBetter: true,
    },
    ...(toOurs ? moved : []),
    {
      key: 'net',
      label: 'Net',
      minor: t.netMinor ?? 0,
      // Not red: a week with no paycheck in it is below zero, and nothing's wrong.
      kind: 'liability',
      now: t.netMinor ?? 0,
      before: before?.netMinor,
    },
  ];
}

const EACH: Record<Granularity, string> = {
  day: 'a day',
  week: 'a week',
  month: 'a month',
  quarter: 'a quarter',
  year: 'a year',
};

/**
 * Cash flow's totals. In the report they're the open period's (this week, month or quarter, or
 * the one chosen), each with the average per period, and the whole range's below. On the
 * dashboard, with no period open, they're the range's.
 */
export function CashFlowTotalsRow({
  flow,
  members,
  lens,
  period,
  rangeLabel,
}: {
  flow: CashFlow;
  members: HouseholdMember[];
  lens: Lens;
  period?: CashFlowBucket;
  /** What the range is called ("This year so far"), above its totals. */
  rangeLabel?: string;
}) {
  const c = flow.currency;
  const today = useToday();
  const line = contributionLine(flow, lens);
  const span = formatSpan(flow.range.from, flow.range.to);
  const nameOf = (id: string | null) => {
    const m = members.find((x) => x.id === id);
    return m ? (m.isYou ? 'you' : m.displayName) : 'someone else';
  };
  const grid = clsx(
    'grid gap-4',
    line.label ? 'grid-cols-2 sm:grid-cols-4' : period ? 'grid-cols-3' : 'sm:grid-cols-3',
  );
  const range = totalsOf(flow.totals, flow.comparison, line);
  const averages =
    flow.averages.netMinor === null
      ? null
      : new Map(totalsOf(flow.averages, null, line).map((t) => [t.key, t]));
  const figures = (totals: Total[], small: boolean) => (
    <dl className={small ? grid : clsx(grid, period && !line.label && 'max-sm:grid-cols-1')}>
      {totals.map(({ key, label, minor, kind, now, before, lessIsBetter }) => {
        const average = small || !period ? undefined : averages?.get(key);
        return (
          <div key={key}>
            <dt className={clsx('text-muted', small ? 'text-xs' : 'text-sm')}>{label}</dt>
            <dd className="space-y-0.5">
              <Amount
                minor={minor}
                currency={c}
                kind={kind}
                className={clsx('block', small ? 'text-sm font-medium' : 'text-xl font-semibold')}
              />
              {before !== undefined ? (
                <Delta now={now} before={before} lessIsBetter={lessIsBetter} />
              ) : null}
              {average ? (
                <span className="block text-xs text-muted">
                  Average{' '}
                  <Amount
                    minor={average.minor}
                    currency={c}
                    kind="liability"
                    className="text-muted"
                  />{' '}
                  {EACH[flow.range.granularity ?? 'month']}
                </span>
              ) : null}
            </dd>
          </div>
        );
      })}
    </dl>
  );
  const contributors = flow.contributors.length ? (
    <p className="text-xs text-muted">
      Contributions:{' '}
      {flow.contributors.map((x, i) => (
        <Fragment key={x.memberId ?? 'other'}>
          {i ? ', ' : ''}
          <Amount minor={x.amountMinor} currency={c} kind="balance" /> from {nameOf(x.memberId)}
        </Fragment>
      ))}
      .
    </p>
  ) : null;
  if (!period) {
    return (
      <div className="space-y-3">
        {figures(range, false)}
        {contributors}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <section aria-label="This period" className="space-y-3">
        <h2 className="font-semibold">
          {periodName(period, flow.range.granularity ?? 'month', today)}
          {period.partial ? (
            <span className="font-normal text-muted"> {partialNote(period, today)}</span>
          ) : null}
        </h2>
        {figures(totalsOf(period, null, line), false)}
      </section>
      <section aria-label="The whole range" className="space-y-2 border-t border-border pt-4">
        <h3 className="text-xs text-muted">
          {rangeLabel ? (
            <>
              <span className="font-medium text-fg">{rangeLabel}</span>
              {rangeLabel === span ? '' : ` · ${span}`}
            </>
          ) : (
            span
          )}
          {flow.range.comparison
            ? `, compared with ${formatSpan(flow.range.comparison.from, flow.range.comparison.to)}`
            : ''}
        </h3>
        {figures(range, true)}
        {contributors}
      </section>
    </div>
  );
}
