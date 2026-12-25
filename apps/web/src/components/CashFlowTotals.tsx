// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlow, HouseholdMember } from '@fiscus/shared';
import { clsx } from 'clsx';
import { Fragment } from 'react';
import type { Lens } from '../lib/lens.js';
import { Amount } from './Amount.js';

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
  label: string;
  minor: number;
  /** What a comparison goes by: a size, whichever way the money went. */
  now: number;
  before?: number;
  lessIsBetter?: boolean;
}

/** Cash flow's totals, how they compare, and who contributed: on the dashboard and in its report. */
export function CashFlowTotalsRow({
  flow,
  members,
  lens,
}: {
  flow: CashFlow;
  members: HouseholdMember[];
  lens: Lens;
}) {
  const c = flow.currency;
  const { label: contributed, toOurs } = contributionLine(flow, lens);
  const nameOf = (id: string | null) => {
    const m = members.find((x) => x.id === id);
    return m ? (m.isYou ? 'you' : m.displayName) : 'someone else';
  };
  const moved: Total[] = contributed
    ? [
        {
          label: contributed,
          minor: flow.totals.contributionsMinor,
          now: Math.abs(flow.totals.contributionsMinor),
          before: flow.comparison ? Math.abs(flow.comparison.contributionsMinor) : undefined,
        },
      ]
    : [];
  const totals: Total[] = [
    {
      label: 'Money in',
      minor: flow.totals.incomeMinor,
      now: flow.totals.incomeMinor,
      before: flow.comparison?.incomeMinor,
    },
    ...(toOurs ? [] : moved),
    {
      label: 'Money out',
      minor: -flow.totals.spendingMinor,
      now: flow.totals.spendingMinor,
      before: flow.comparison?.spendingMinor,
      lessIsBetter: true,
    },
    ...(toOurs ? moved : []),
    {
      label: 'Net',
      minor: flow.totals.netMinor,
      now: flow.totals.netMinor,
      before: flow.comparison?.netMinor,
    },
  ];
  return (
    <div className="space-y-3">
      <dl
        className={clsx(
          'grid gap-4',
          contributed ? 'grid-cols-2 sm:grid-cols-4' : 'sm:grid-cols-3',
        )}
      >
        {totals.map(({ label, minor, now, before, lessIsBetter }) => (
          <div key={label}>
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="space-y-0.5">
              <Amount
                minor={minor}
                currency={c}
                kind={label === 'Net' || (label === contributed && !toOurs) ? 'balance' : 'flow'}
                className="block text-xl font-semibold"
              />
              {before !== undefined ? (
                <Delta now={now} before={before} lessIsBetter={lessIsBetter} />
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
      {flow.contributors.length ? (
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
      ) : null}
    </div>
  );
}
