// SPDX-License-Identifier: AGPL-3.0-or-later
import { Link } from '@tanstack/react-router';

const REPORTS = [
  ['cash-flow', 'Cash flow'],
  ['spending', 'Spending'],
  ['income', 'Income'],
  ['net-worth', 'Net worth'],
] as const;

/** What moves with you from one report to the next: when, and whose money. */
const KEPT = ['lens', 'range', 'from', 'to', 'granularity', 'compare', 'period'];

/** The reports, as links: each is a page of its own (reports walkthrough §2). */
export function ReportTabs({ householdId }: { householdId: string }) {
  return (
    <nav
      aria-label="Reports"
      className="flex gap-1 overflow-x-auto border-b border-border print:hidden"
    >
      {REPORTS.map(([path, label]) => (
        <Link
          key={path}
          to={`/h/${householdId}/reports/${path}`}
          search={(prev: Record<string, unknown>) =>
            Object.fromEntries(Object.entries(prev).filter(([k]) => KEPT.includes(k)))
          }
          className="-mb-px flex min-h-11 items-center border-b-2 border-transparent px-3 text-sm whitespace-nowrap text-muted outline-none hover:text-fg focus-visible:rounded-t-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-fg sm:min-h-9"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
