// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlow, CashFlowBucket } from '@fiscus/shared';
import { clsx } from 'clsx';
import { type FlowBar, flowBars, flowScale } from '../lib/flow-chart.js';
import { hatch, partialNote, PeriodChart, periodName, useMoney } from './PeriodChart.js';

const COLORS: Record<FlowBar['key'], string> = {
  in: 'bg-positive',
  contributions: 'bg-(--chart-1)',
  out: 'bg-muted',
};

/** Money in and out for each period, with net as a line (reports walkthrough §2). */
export function CashFlowChart({
  flow,
  selected,
  onSelect,
  contributions,
  contributionsLabel,
  today,
}: {
  flow: CashFlow;
  selected: string;
  onSelect: (start: string) => void;
  contributions: 'in' | 'out' | null;
  contributionsLabel: string | null;
  today: string;
}) {
  const money = useMoney(flow.currency);
  const first = flow.buckets.findIndex((b) => b.incomeMinor !== null);
  const shown = flow.buckets.slice(Math.max(0, first));
  const scale = flowScale(shown);
  const { y } = scale;
  const zero = y(0);
  // A bar that's zero in every period (money in, under Ours, often) only pushes the others aside.
  const used = new Set(
    shown.flatMap((b) => flowBars(b, contributions).filter((x) => x.minor !== 0)).map((x) => x.key),
  );
  const barsOf = (b: CashFlowBucket) => flowBars(b, contributions).filter((x) => used.has(x.key));
  const granularity = flow.range.granularity ?? 'month';
  const describe = (b: CashFlowBucket) =>
    [
      `${periodName(b, granularity, today)}${b.partial ? `, ${partialNote(b, today)}` : ''}`,
      `in ${money(b.incomeMinor ?? 0)}`,
      ...(contributionsLabel
        ? [`${contributionsLabel} ${money(Math.abs(b.contributionsMinor ?? 0))}`]
        : []),
      `out ${money(b.spendingMinor ?? 0)}`,
      `net ${money(b.netMinor ?? 0)}`,
    ].join(', ');
  return (
    <PeriodChart
      periods={shown}
      granularity={granularity}
      currency={flow.currency}
      scale={scale}
      selected={selected}
      onSelect={onSelect}
      label="Money in and out by period"
      describe={describe}
      bars={(b) => (
        <span className="absolute inset-y-0 left-1/2 flex w-4/5 max-w-24 -translate-x-1/2 gap-px sm:gap-0.5">
          {barsOf(b).map((bar) => (
            <span key={bar.key} className="relative h-full min-w-0 flex-1">
              <span
                className={clsx(
                  'absolute inset-x-0 rounded-[2px]',
                  COLORS[bar.key],
                  b.partial && 'opacity-70',
                )}
                style={{
                  top: `${Math.min(zero, y(bar.minor))}%`,
                  height: `${Math.abs(zero - y(bar.minor))}%`,
                  ...(b.partial ? hatch : {}),
                }}
              />
            </span>
          ))}
        </span>
      )}
      overlay={(center) => (
        <>
          <svg
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 size-full overflow-visible"
          >
            <polyline
              points={shown.map((b, i) => `${center(i)},${y(b.netMinor ?? 0)}`).join(' ')}
              fill="none"
              stroke="var(--fg)"
              strokeWidth={2}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {shown.length <= 24
            ? shown.map((b, i) => (
                <span
                  key={b.start}
                  aria-hidden
                  className="pointer-events-none absolute size-2 -translate-1/2 rounded-full border-2 border-fg bg-surface"
                  style={{ left: `${center(i)}%`, top: `${y(b.netMinor ?? 0)}%` }}
                />
              ))
            : null}
        </>
      )}
      legend={
        <>
          {barsOf(shown[0]!).map(({ key }) => (
            <span key={key} className="flex items-center gap-1.5">
              <span aria-hidden className={clsx('size-2.5 rounded-[3px]', COLORS[key])} />
              {key === 'in' ? 'Money in' : key === 'out' ? 'Money out' : contributionsLabel}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 rounded bg-fg" /> Net
          </span>
        </>
      }
    />
  );
}
