// SPDX-License-Identifier: AGPL-3.0-or-later
import { formatMoney, type Granularity, minorUnitExponent } from '@fiscus/shared';
import { clsx } from 'clsx';
import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { useLocale } from 'react-aria-components';
import { axisLabel, showLabel } from '../lib/flow-chart.js';
import { periodLabel } from '../lib/ranges.js';

export interface Period {
  start: string;
  end: string;
  partial: boolean;
}

/** A period that isn't over yet (ADR 0011 §3). */
export const hatch = {
  backgroundImage:
    'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklab, var(--surface) 55%, transparent) 4px 7px)',
};

/** Partial because it isn't over, or because the range starts or ends inside it. */
export const partialNote = (b: Pick<Period, 'end'>, today: string) =>
  b.end >= today ? 'so far' : 'part of it';

export const periodName = (b: Period, granularity: Granularity, today: string) =>
  periodLabel(b, granularity, { cutOff: b.partial && b.end < today });

/** "December so far", "Oct 1 – 4 part of it": a period where there's no room for a second line. */
export const nameOfPeriod = (p: Period, granularity: Granularity, today: string) =>
  `${periodName(p, granularity, today)}${p.partial ? ` ${partialNote(p, today)}` : ''}`;

/**
 * The frame every report's chart by period shares (reports walkthrough R11): gridlines, labels, and
 * a button for each period that opens it. The arrow keys move between them, so the chart is one
 * tab stop. A table beside it has the same numbers.
 */
export function PeriodChart<P extends Period>({
  periods,
  granularity,
  currency,
  scale,
  selected,
  onSelect,
  label,
  describe,
  bars,
  overlay,
  legend,
}: {
  periods: P[];
  granularity: Granularity;
  currency: string;
  /** Gridlines, and where an amount falls: 0–100 from the top. */
  scale: { ticks: number[]; y: (minor: number) => number };
  /** The chosen period's start. */
  selected: string;
  onSelect: (start: string) => void;
  label: string;
  /** What a period's button says. */
  describe: (p: P) => string;
  bars: (p: P) => ReactNode;
  /** Drawn over the bars; `center` is a period's middle, 0–100 from the left. */
  overlay?: (center: (i: number) => number) => ReactNode;
  /** What the bars' colors are; null for a chart without bars, where nothing's striped. */
  legend: ReactNode;
}) {
  const { locale } = useLocale();
  const plot = useRef<HTMLDivElement>(null);
  const { ticks, y } = scale;
  const compact = (minor: number) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(minor / 10 ** minorUnitExponent(currency));
  const count = periods.length;
  const years =
    Date.parse(periods.at(-1)!.start) - Date.parse(periods[0]!.start) > 366 * 86_400_000;
  const atEdge = (i: number) => i === count - 1 && count > 7;
  const center = (i: number) => ((i + 0.5) / count) * 100;
  const onKey = (e: KeyboardEvent, i: number) => {
    const to =
      e.key === 'ArrowLeft'
        ? Math.max(0, i - 1)
        : e.key === 'ArrowRight'
          ? Math.min(count - 1, i + 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? count - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    onSelect(periods[to]!.start);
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
          <div ref={plot} role="group" aria-label={label} className="relative flex h-52 sm:h-64">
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
            {periods.map((p, i) => (
              <button
                key={p.start}
                type="button"
                aria-label={describe(p)}
                aria-pressed={p.start === selected}
                tabIndex={p.start === selected ? 0 : -1}
                onClick={() => onSelect(p.start)}
                onKeyDown={(e) => onKey(e, i)}
                title={describe(p)}
                className={clsx(
                  'relative h-full min-w-0 flex-1 cursor-pointer rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-accent',
                  p.start === selected ? 'bg-accent/10' : 'hover:bg-surface-2/60',
                )}
              >
                {bars(p)}
              </button>
            ))}
            {overlay?.(center)}
          </div>
          <div aria-hidden className="relative mt-1.5 h-4 text-xs text-muted">
            {periods.map((p, i) =>
              showLabel(i, count, 7) || showLabel(i, count, 4) ? (
                <span
                  key={p.start}
                  className={clsx(
                    'absolute whitespace-nowrap',
                    // The last of many narrow periods ends at the edge rather than past it.
                    !atEdge(i) && '-translate-x-1/2',
                    // Fewer on a phone, evenly spaced on both.
                    !showLabel(i, count, 4) && 'max-sm:hidden',
                    !showLabel(i, count, 7) && 'sm:hidden',
                  )}
                  style={atEdge(i) ? { right: 0 } : { left: `${center(i)}%` }}
                >
                  {axisLabel(p.start, granularity, locale, years)}
                </span>
              ) : null,
            )}
          </div>
        </div>
      </div>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {legend}
        {legend !== null && periods.some((p) => p.partial) ? (
          <span>Striped: not a whole {granularity}</span>
        ) : null}
      </figcaption>
    </figure>
  );
}

/** A period's amounts, spoken: in the viewer's language. */
export function useMoney(currency: string) {
  const { locale } = useLocale();
  return (minor: number) => formatMoney(minor, currency, { locale });
}
