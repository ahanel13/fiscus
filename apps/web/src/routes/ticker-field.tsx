// SPDX-License-Identifier: AGPL-3.0-or-later
import type { SecuritySuggestion } from '@fiscus/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import { ComboBox, SelectItem } from '../components/ui.js';

// A ticker, suggested while it's typed (#142): your household's securities, then US-listed
// symbols, then Finnhub's search. Picking one fills its name too; anything else typed is kept as
// it is, for a ticker nobody suggested.

const kindLabel: Partial<Record<SecuritySuggestion['type'], string>> = {
  etf: 'ETF',
  mutual_fund: 'Fund',
  stock: 'Stock',
};

/** `value`, once it's stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export function TickerField({
  householdId,
  value,
  onChange,
  onPick,
  label,
  className,
}: {
  householdId: string;
  value: string;
  onChange: (ticker: string) => void;
  /** A suggestion was chosen: its ticker and name. */
  onPick: (s: SecuritySuggestion) => void;
  label?: string;
  className?: string;
}) {
  const q = useSettled(value.trim(), 200);
  const search = useQuery({
    queryKey: ['households', householdId, 'securities', 'search', q.toUpperCase()],
    queryFn: async () =>
      (
        await api<{ data: SecuritySuggestion[] }>(
          'GET',
          `/api/v1/households/${householdId}/securities/search?q=${encodeURIComponent(q)}`,
        )
      ).data,
    enabled: q.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
  const items = q.length > 0 ? (search.data ?? []) : [];
  // Typing outruns the search: the list opens straight away and fills in as answers arrive.
  const waiting = value.trim() !== q || search.isFetching;
  return (
    <ComboBox
      {...(label ? { label } : { 'aria-label': 'Ticker' })}
      placeholder="Ticker"
      className={className}
      allowsCustomValue
      allowsEmptyCollection
      emptyText={waiting ? 'Searching…' : 'No suggestions: keep typing the ticker'}
      menuTrigger="input"
      // The server already matched by ticker and name.
      defaultFilter={() => true}
      inputValue={value}
      onInputChange={(v) => onChange(v.toUpperCase())}
      items={items.map((s) => ({ id: s.ticker, ...s }))}
      onSelectionChange={(key) => {
        const s = items.find((x) => x.ticker === key);
        if (s) onPick(s);
      }}
    >
      {(s) => (
        <SelectItem id={s.ticker} textValue={s.ticker}>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="font-medium">{s.ticker}</span>
            <span className="truncate text-muted">{s.name}</span>
            {kindLabel[s.type] ? (
              <span className="ml-auto shrink-0 text-xs text-muted">{kindLabel[s.type]}</span>
            ) : null}
          </span>
        </SelectItem>
      )}
    </ComboBox>
  );
}
