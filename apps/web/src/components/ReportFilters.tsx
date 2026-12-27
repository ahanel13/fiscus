// SPDX-License-Identifier: AGPL-3.0-or-later
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { SlidersHorizontal, X } from 'lucide-react';
import { DialogTrigger } from 'react-aria-components';
import { accountsQuery, categoriesQuery, tagsQuery } from '../api/queries.js';
import type { Lens } from '../lib/lens.js';
import { Badge, Button, Checkbox, Dialog, DialogActions } from './ui.js';

export const FILTERS = ['accounts', 'categories', 'tags'] as const;
export type FilterKey = (typeof FILTERS)[number];
export type ReportFilterValues = Record<FilterKey, string[]>;

/** The report's filters, kept in the URL so it can be bookmarked and Back returns to it. */
export function useReportFilters() {
  const search = useSearch({ strict: false }) as Partial<Record<FilterKey, unknown>>;
  const navigate = useNavigate();
  const read = (k: FilterKey) =>
    typeof search[k] === 'string' ? search[k].split(',').filter(Boolean) : [];
  const values: ReportFilterValues = {
    accounts: read('accounts'),
    categories: read('categories'),
    tags: read('tags'),
  };
  const set = (patch: Partial<ReportFilterValues>) =>
    void navigate({
      to: '.',
      replace: true,
      resetScroll: false,
      search: (prev: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...prev };
        for (const k of FILTERS) {
          const v = patch[k];
          if (!v) continue;
          if (v.length) next[k] = v.join(',');
          else delete next[k];
        }
        return next;
      },
    });
  return { values, set };
}

/** Accounts, categories and tags to narrow a report to: any of each, in all of them. */
export function ReportFilters({
  householdId,
  lens,
  side,
  filters: { values, set },
}: {
  householdId: string;
  lens: Lens;
  side: 'in' | 'out';
  filters: ReturnType<typeof useReportFilters>;
}) {
  const accounts = useQuery(accountsQuery(householdId, lens)).data ?? [];
  const groups = useQuery(categoriesQuery(householdId)).data ?? [];
  const tags = useQuery(tagsQuery(householdId)).data ?? [];
  const categories = groups
    .filter((g) => g.kind !== 'transfer')
    .filter((g) =>
      // Uncategorized deposits are money in too.
      side === 'in'
        ? g.kind === 'income' || g.categories.some((c) => c.systemKey === 'uncategorized')
        : g.kind !== 'income',
    )
    .flatMap((g) =>
      side === 'in' && g.kind !== 'income'
        ? g.categories.filter((c) => c.systemKey === 'uncategorized')
        : g.categories,
    );
  const options: Record<FilterKey, { id: string; name: string }[]> = { accounts, categories, tags };
  const labels: Record<FilterKey, string> = {
    accounts: 'Accounts',
    categories: 'Categories',
    tags: 'Tags',
  };
  const on = FILTERS.reduce((n, k) => n + values[k].length, 0);
  const toggle = (k: FilterKey, id: string, chosen: boolean) =>
    set({ [k]: chosen ? [...values[k], id] : values[k].filter((x) => x !== id) });
  const clear = () => set({ accounts: [], categories: [], tags: [] });
  return (
    <>
      <DialogTrigger>
        <Button variant="secondary">
          <SlidersHorizontal aria-hidden className="size-4" /> Filters
          {on ? (
            <Badge tone="accent">
              {on}
              <span className="sr-only"> on</span>
            </Badge>
          ) : null}
        </Button>
        <Dialog title="Filters" size="md">
          {(close) => (
            <div className="space-y-5">
              {FILTERS.filter((k) => options[k].length > 0).map((k) => (
                <fieldset key={k}>
                  <legend className="mb-1 text-sm font-medium">{labels[k]}</legend>
                  <div className="grid max-h-52 gap-x-4 overflow-y-auto rounded-md border border-border px-3 py-1 sm:grid-cols-2">
                    {options[k].map((o) => (
                      <Checkbox
                        key={o.id}
                        isSelected={values[k].includes(o.id)}
                        onChange={(v) => toggle(k, o.id, v)}
                      >
                        <span className="min-w-0 truncate">{o.name}</span>
                      </Checkbox>
                    ))}
                  </div>
                </fieldset>
              ))}
              <DialogActions>
                {on ? (
                  <Button variant="ghost" onPress={clear}>
                    Clear all
                  </Button>
                ) : null}
                <Button onPress={close}>Done</Button>
              </DialogActions>
            </div>
          )}
        </Dialog>
      </DialogTrigger>
      {on ? (
        <div role="group" aria-label="Filters on" className="flex basis-full flex-wrap gap-2">
          {FILTERS.flatMap((k) =>
            values[k].map((id) => {
              const name = options[k].find((o) => o.id === id)?.name ?? labels[k];
              return (
                <button
                  key={`${k}${id}`}
                  type="button"
                  onClick={() => toggle(k, id, false)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-sm outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {name} <X aria-hidden className="size-3.5" />
                  <span className="sr-only">: remove this filter</span>
                </button>
              );
            }),
          )}
        </div>
      ) : null}
    </>
  );
}
