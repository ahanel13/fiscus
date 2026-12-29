// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ReactNode } from 'react';
import { allowedGranularities, type Granularity, type RangeMeta } from '@fiscus/shared';
import { SMALL, useMediaQuery } from '../lib/media.js';
import type { RangeState } from '../lib/use-range.js';
import { CompareSelect, PeriodStepper, RangeSelect } from './RangeControls.js';
import { SegmentedControl, Select, SelectItem } from './ui.js';

const BY: Record<Granularity, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
};

/**
 * What a report covers and how it's cut up, side by side so they read as one: "This year, by
 * week". Only the slices that suit the range are offered; with one, it's just said.
 */
export function ReportControls({
  state,
  answered,
  compare = true,
  action,
}: {
  state: RangeState;
  /** What the API resolved the range to: for "all time", only it knows how long that is. */
  answered: RangeMeta | undefined;
  /** Whether the report can be compared with an earlier period. */
  compare?: boolean;
  /** Export, at the end of the row. */
  action?: ReactNode;
}) {
  // A dropdown on a phone, so "This year, by week" stays on one line.
  const wide = useMediaQuery(SMALL);
  const allTime = state.selection.range === 'all_time';
  const known = allTime ? answered : state.resolved;
  const slices = known ? allowedGranularities(known.from, known.to) : [];
  const slice = (allTime ? answered?.granularity : undefined) ?? state.granularity;
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-3 print:hidden">
      <div role="group" aria-label="What to show" className="flex flex-wrap items-start gap-2.5">
        <RangeSelect state={state} align="start" />
        {known ? (
          <div className="flex min-h-11 items-center gap-2.5 sm:min-h-9.5">
            <span className="text-sm text-muted">by</span>
            {slices.length > 1 && !wide ? (
              <Select
                aria-label="Group by"
                value={slice}
                onChange={(g) => g && state.setGranularity(g as Granularity)}
                triggerClassName="min-w-28"
              >
                {slices.map((g) => (
                  <SelectItem key={g} id={g}>
                    {BY[g]}
                  </SelectItem>
                ))}
              </Select>
            ) : slices.length > 1 ? (
              <SegmentedControl
                aria-label="Group by"
                options={slices.map((g) => ({ value: g, label: BY[g] }))}
                value={slice}
                onChange={(g: Granularity) => state.setGranularity(g)}
              />
            ) : (
              <span className="text-sm">{BY[slice].toLowerCase()}</span>
            )}
          </div>
        ) : null}
      </div>
      <PeriodStepper state={state} />
      <div className="flex items-start gap-2.5 sm:ml-auto">
        {compare ? <CompareSelect state={state} /> : null}
        {action}
      </div>
    </div>
  );
}
