// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type CashFlow,
  type CashFlowBucket,
  formatMoney,
  type Granularity,
  minorUnitExponent,
} from '@fiscus/shared';
import { clsx } from 'clsx';
import { type KeyboardEvent, useRef } from 'react';
import { useLocale } from 'react-aria-components';
import { axisLabel, type FlowBar, flowBars, flowScale, showLabel } from '../lib/flow-chart.js';
import { periodLabel } from '../lib/ranges.js';

/** A period that isn't over yet (ADR 0011 §3). */
export const hatch = {
  backgroundImage:
    'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklab, var(--surface) 55%, transparent) 4px 7px)',
};

/** Partial because it isn't over, or because the range starts or ends inside it. */
export const partialNote = (b: Pick<CashFlowBucket, 'end'>, today: string) =>
  b.end >= today ? 'so far' : 'part of it';

export const periodName = (b: CashFlowBucket, granularity: Granularity, today: string) =>
  periodLabel(b, granularity, { cutOff: b.partial && b.end < today });

const COLORS: Record<FlowBar['key'], string> = {
  in: 'bg-positive',
  contributions: 'bg-(--chart-1)',
  out: 'bg-muted',
};

/**
 * Money in and out for each period, with net as a line (reports walkthrough §2, R11). Each period
 * is a button that shows what made it up; the arrow keys move between them, so the chart is one
 * tab stop. The table below it has the same numbers.
 */
export function CashFlowChart({
  flow,
  selected,
  onSelect,
  contributions,
  contributionsLabel,
  today,
}: {
  flow: CashFlow;
  /** The chosen period's start. */
  selected: string;
  onSelect: (start: string) => void;
  contributions: 'in' | 'out' | null;
  contributionsLabel: string | null;
  today: string;
}) {
  const { locale } = useLocale();
  const plot = useRef<HTMLDivElement>(null);
  const first = flow.buckets.findIndex((b) => b.incomeMinor !== null);
  const shown = flow.buckets.slice(Math.max(0, first));
  const { ticks, y } = flowScale(shown);
  const zero = y(0);
  // A bar that's zero in every period (money in, under Ours, often) only pushes the others aside.
  const used = new Set(
    shown.flatMap((b) => flowBars(b, contributions).filter((x) => x.minor !== 0)).map((x) => x.key),
  );
  const barsOf = (b: CashFlowBucket) => flowBars(b, contributions).filter((x) => used.has(x.key));
  const granularity = flow.range.granularity ?? 'month';
  const money = (minor: number) => formatMoney(minor, flow.currency, { locale });
  const compact = (minor: number) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: flow.currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(minor / 10 ** minorUnitExponent(flow.currency));
  const years = Date.parse(shown.at(-1)!.start) - Date.parse(shown[0]!.start) > 366 * 86_400_000;
  const atEdge = (i: number) => i === shown.length - 1 && shown.length > 7;
  const center = (i: number) => ((i + 0.5) / shown.length) * 100;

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

  const onKey = (e: KeyboardEvent, i: number) => {
    const to =
      e.key === 'ArrowLeft'
        ? Math.max(0, i - 1)
        : e.key === 'ArrowRight'
          ? Math.min(shown.length - 1, i + 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? shown.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    onSelect(shown[to]!.start);
    plot.current?.querySelectorAll('button')[to]?.focus();
  };

  return (
    <figure className="space-y-3">
      <div className="flex gap-2">
        <div aria-hidden className="relative h-52 w-12 shrink-0 text-xs text-muted sm:h-64">
          {ticks.map((t) => (
            <span
              key={t}
              className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
              style={{ top: `${y(t)}%` }}
            >
              {compact(t)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            ref={plot}
            role="group"
            aria-label="Money in and out by period"
            className="relative flex h-52 sm:h-64"
          >
            <svg
              aria-hidden
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
            >
              {ticks.map((t) => (
                <line
                  key={t}
                  x1={0}
                  x2={100}
                  y1={y(t)}
                  y2={y(t)}
                  stroke={t === 0 ? 'var(--border-strong)' : 'var(--border)'}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            {shown.map((b, i) => (
              <button
                key={b.start}
                type="button"
                aria-label={describe(b)}
                aria-pressed={b.start === selected}
                tabIndex={b.start === selected ? 0 : -1}
                onClick={() => onSelect(b.start)}
                onKeyDown={(e) => onKey(e, i)}
                title={describe(b)}
                className={clsx(
                  'relative h-full min-w-0 flex-1 cursor-pointer rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-accent',
                  b.start === selected ? 'bg-accent/10' : 'hover:bg-surface-2/60',
                )}
              >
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
              </button>
            ))}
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
          </div>
          <div aria-hidden className="relative mt-1.5 h-4 text-xs text-muted">
            {shown.map((b, i) =>
              showLabel(i, shown.length, 7) || showLabel(i, shown.length, 4) ? (
                <span
                  key={b.start}
                  className={clsx(
                    'absolute whitespace-nowrap',
                    // The last of many narrow periods ends at the edge rather than past it.
                    !atEdge(i) && '-translate-x-1/2',
                    // Fewer on a phone, evenly spaced on both.
                    !showLabel(i, shown.length, 4) && 'max-sm:hidden',
                    !showLabel(i, shown.length, 7) && 'sm:hidden',
                  )}
                  style={atEdge(i) ? { right: 0 } : { left: `${center(i)}%` }}
                >
                  {axisLabel(b.start, granularity, locale, years)}
                </span>
              ) : null,
            )}
          </div>
        </div>
      </div>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {barsOf(shown[0]!).map(({ key }) => (
          <span key={key} className="flex items-center gap-1.5">
            <span aria-hidden className={clsx('size-2.5 rounded-[3px]', COLORS[key])} />
            {key === 'in' ? 'Money in' : key === 'out' ? 'Money out' : contributionsLabel}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-4 rounded bg-fg" /> Net
        </span>
        {shown.some((b) => b.partial) ? <span>Striped: not a whole {granularity}</span> : null}
      </figcaption>
    </figure>
  );
}
