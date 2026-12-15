// SPDX-License-Identifier: AGPL-3.0-or-later
import type { InvestmentPerformance } from '@fiscus/shared';
import { type KeyboardEvent, type PointerEvent, useId, useRef, useState } from 'react';
import { pointAt, scales, stepPath } from '../lib/balance-chart.js';
import { Amount } from './Amount.js';
import { DateText } from './ui.js';

/**
 * Investments' value over a range (#144, investments walkthrough §1, I3): two lines, the value
 * and what was put in (the start value plus money in, less money out), so a fall that's a
 * withdrawal doesn't read as a loss. The gap between them is what the market did. A crosshair
 * shows both on a day: point at it, or focus it and use the arrow keys.
 */
export function PerformanceChart({
  series,
  from,
  to,
  currency,
}: {
  series: InvestmentPerformance['series'];
  from: string;
  to: string;
  currency: string;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const summaryId = useId();
  const [active, setActive] = useState<number | null>(null);
  if (series.length === 0) return null;

  const values = series.map((p) => ({ date: p.asOf, amountMinor: p.valueMinor }));
  const put = series.map((p) => ({ date: p.asOf, amountMinor: p.contributedMinor }));
  const { x, y } = scales([...values, ...put], from, to);
  const shown = active === null ? null : series[active]!;
  const first = series[0]!;
  const last = series.at(-1)!;

  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = plot.current!.getBoundingClientRect();
    setActive(pointAt(values, x, ((e.clientX - box.left) / box.width) * 100));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const current = active ?? series.length - 1;
    const next =
      e.key === 'ArrowLeft'
        ? Math.max(current - 1, 0)
        : e.key === 'ArrowRight'
          ? Math.min(current + 1, series.length - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? series.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
  };

  return (
    <figure className="space-y-2">
      <div
        ref={plot}
        role="group"
        aria-label="Value and what was put in"
        aria-describedby={summaryId}
        tabIndex={0}
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? series.length - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
        className="relative h-44 touch-pan-y rounded-sm text-accent outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent sm:h-56"
      >
        <svg
          aria-hidden
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible"
        >
          <path
            d={stepPath(put, to, x, y)}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth={2}
            strokeDasharray="5 4"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={stepPath(values, to, x, y)}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {shown ? (
          <>
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-border-strong"
              style={{ left: `${x(shown.asOf)}%` }}
            />
            <div
              className={
                'pointer-events-none absolute top-1 z-10 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap text-fg shadow-sm ' +
                (x(shown.asOf) > 60 ? '-ml-2 -translate-x-full' : 'ml-2')
              }
              style={{ left: `${x(shown.asOf)}%` }}
            >
              <span className="block text-muted">
                <DateText value={shown.asOf} format="date" />
              </span>
              <span className="block">
                Value{' '}
                <Amount
                  minor={shown.valueMinor}
                  currency={currency}
                  kind="balance"
                  className="font-medium"
                />
              </span>
              <span className="block text-muted">
                Put in <Amount minor={shown.contributedMinor} currency={currency} kind="balance" />
              </span>
            </div>
          </>
        ) : null}
      </div>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-4 rounded bg-accent" /> Value
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="w-4 border-t-2 border-dashed border-border-strong" /> Put in
        </span>
        <span id={summaryId} className="sr-only">
          From <DateText value={first.asOf} format="date" />, worth{' '}
          <Amount minor={first.valueMinor} currency={currency} kind="balance" />, to{' '}
          <DateText value={last.asOf} format="date" />, worth{' '}
          <Amount minor={last.valueMinor} currency={currency} kind="balance" />, of which{' '}
          <Amount minor={last.contributedMinor} currency={currency} kind="balance" /> was put in.
        </span>
      </figcaption>
      <p aria-live="polite" className="sr-only">
        {shown ? (
          <>
            <DateText value={shown.asOf} format="date" />: worth{' '}
            <Amount minor={shown.valueMinor} currency={currency} kind="balance" />, put in{' '}
            <Amount minor={shown.contributedMinor} currency={currency} kind="balance" />
          </>
        ) : null}
      </p>
    </figure>
  );
}
