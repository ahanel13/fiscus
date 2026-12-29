// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Household, HouseholdMember, RangeMeta } from '@fiscus/shared';
import { type Lens, lensOptions } from './lens.js';
import { formatSpan } from './ranges.js';

/** What an exported report is a report of: whose view, when, compared with and narrowed to what. */
export function aboutReport({
  household,
  members,
  lens,
  showLens,
  rangeLabel,
  range,
  narrowed = [],
  today,
}: {
  household: Household;
  members: HouseholdMember[];
  lens: Lens;
  showLens: boolean;
  rangeLabel: string;
  range?: RangeMeta | undefined;
  /** What it's filtered to, in words. */
  narrowed?: string[];
  today: string;
}): string[] {
  const you = members.find((m) => m.isYou)?.displayName;
  const span = range ? formatSpan(range.from, range.to) : null;
  return [
    `${household.name}${showLens ? `: ${lensOptions(members).find((o) => o.value === lens)?.label ?? 'All'}` : ''}`,
    span && span !== rangeLabel ? `${rangeLabel}, ${span}` : rangeLabel,
    ...(range?.comparison
      ? [`Compared with ${formatSpan(range.comparison.from, range.comparison.to)}`]
      : []),
    ...(narrowed.length ? [`Only ${narrowed.join(', ')}`] : []),
    `Made ${formatSpan(today, today)}${you ? `, from what ${you} can see` : ''}`,
  ];
}
