// SPDX-License-Identifier: AGPL-3.0-or-later
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { Period } from './PeriodChart.js';
import { Button, SegmentedControl } from './ui.js';

// A chart is a way to look at a report, not a report (reports walkthrough R2): the same numbers,
// as bars over time or as one period's shape.

/** Bars, or the report's other view, in the URL so Back and a bookmark return to it. */
export function useReportView<V extends string>(other: V): ['bars' | V, (v: 'bars' | V) => void] {
  const search = useSearch({ strict: false }) as { view?: string };
  const navigate = useNavigate();
  return [
    search.view === other ? other : 'bars',
    (v) =>
      void navigate({
        to: '.',
        replace: true,
        resetScroll: false,
        search: (prev: Record<string, unknown>) => {
          const { view: _, zoom: __, ...rest } = prev;
          return v === 'bars' ? rest : { ...rest, view: v };
        },
      }),
  ];
}

export function ViewToggle<V extends string>({
  view,
  onChange,
  other,
}: {
  view: 'bars' | V;
  onChange: (v: 'bars' | V) => void;
  other: { value: V; label: string };
}) {
  return (
    <SegmentedControl
      aria-label="View"
      options={[{ value: 'bars' as const, label: 'Bars' }, other]}
      value={view}
      onChange={onChange}
    />
  );
}

/** ‹ December so far ›: which period a one-period view shows, where there are no bars to choose. */
export function PeriodPicker<P extends Period>({
  periods,
  selected,
  name,
  onSelect,
}: {
  periods: P[];
  selected: string;
  name: string;
  onSelect: (start: string) => void;
}) {
  const i = periods.findIndex((p) => p.start === selected);
  return (
    <div role="group" aria-label="Period" className="flex items-center gap-1 print:hidden">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Earlier"
        isDisabled={i <= 0}
        onPress={() => onSelect(periods[i - 1]!.start)}
      >
        <ChevronLeft aria-hidden className="size-4" />
      </Button>
      <span className="min-w-28 text-center text-sm font-medium" aria-live="polite">
        {name}
      </span>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Later"
        isDisabled={i >= periods.length - 1}
        onPress={() => onSelect(periods[i + 1]!.start)}
      >
        <ChevronRight aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

/** Draws at its real width, so labels aren't stretched and what's too small to read is known. */
export function Measured({
  height,
  children,
}: {
  height: number;
  children: (width: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const read = () => setWidth(Math.floor(el.getBoundingClientRect().width));
    read();
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={ref} className="relative w-full overflow-hidden" style={{ height }}>
      {width > 0 ? children(width) : null}
    </div>
  );
}
