// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type CreateGrant,
  type EquityGrant,
  type EquityOverview,
  formatMoney,
  GRANT_TYPE_LABELS,
  GRANT_TYPES,
  type GrantTypeName,
} from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  Badge,
  Button,
  Card,
  DatePicker,
  DateText,
  Dialog,
  DialogActions,
  Form,
  Select,
  SelectItem,
  Switch,
  TextField,
  toast,
} from '../components/ui.js';

// Equity compensation (#149, investments walkthrough §4, I10, I11): grants from the grant letter,
// what's vested and what isn't at today's price, and the year's vests. Unvested equity isn't net
// worth (I11): it's shown beside it, never added in.

type Data<T> = { data: T };
export const equityQuery = (householdId: string) =>
  queryOptions({
    queryKey: ['households', householdId, 'investments', 'equity'],
    queryFn: async () =>
      (await api<Data<EquityOverview>>('GET', `/api/v1/households/${householdId}/equity`)).data,
  });

const money = (minor: number | null, currency: string) =>
  minor === null ? '—' : formatMoney(minor, currency);
const shares = (s: string) => Number(s).toLocaleString(undefined, { maximumFractionDigits: 4 });

export function Equity({ householdId, canAdd }: { householdId: string; canAdd: boolean }) {
  const data = useQuery(equityQuery(householdId)).data;
  const [editing, setEditing] = useState<EquityGrant | 'new' | null>(null);
  if (!data) return null;
  if (data.grants.length === 0 && !canAdd) return null;
  const c = data.currency;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Equity</h2>
        {canAdd ? (
          <Button size="sm" variant="secondary" onPress={() => setEditing('new')}>
            Add a grant
          </Button>
        ) : null}
      </div>
      {data.grants.length === 0 ? (
        <p className="mt-2 text-sm text-muted">
          RSUs, options or ESPP from work: enter a grant from its letter, and see what’s vested and
          what’s coming.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm">
            <span className="font-medium">{money(data.vestedMinor, c)}</span> vested, plus{' '}
            <span className="font-medium">{money(data.unvestedMinor, c)}</span> unvested
            <span className="text-muted"> (not in net worth until it vests)</span>
          </p>
          <ul className="mt-3 divide-y divide-border text-sm">
            {data.grants.map((g) => (
              <li key={g.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="font-medium">
                    {g.company}
                    {g.ticker ? <span className="text-muted"> · {g.ticker}</span> : null}{' '}
                    <Badge>{g.type.toUpperCase()}</Badge> {g.shared ? <Badge>Shared</Badge> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {shares(g.vestedShares)} of {shares(g.shares)} vested ·{' '}
                    {g.valuedAt ? (
                      <>
                        at {formatMoney(Math.round(Number(g.valuedAt.price) * 100), g.currency)}
                        {g.valuedAt.asOf ? (
                          <>
                            , <DateText value={g.valuedAt.asOf} />
                          </>
                        ) : (
                          ', set by hand'
                        )}
                      </>
                    ) : (
                      'no price yet'
                    )}
                  </p>
                </div>
                <div className="text-right tabular-nums">
                  <p>{money(g.vestedMinor, g.currency)} vested</p>
                  <p className="text-xs text-muted">
                    {money(g.unvestedMinor, g.currency)} unvested
                  </p>
                  {g.yours ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => setEditing(g)}
                      aria-label={`Change the ${g.company} grant`}
                    >
                      Change
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {data.upcoming.length > 0 ? (
            <div className="mt-3 border-t border-border pt-3">
              <h3 className="text-sm font-medium">Vesting in the next 12 months</h3>
              <ul className="mt-1 space-y-0.5 text-sm" aria-label="Upcoming vests">
                {data.upcoming.slice(0, 6).map((v) => (
                  <li key={`${v.grantId}-${v.date}`} className="flex justify-between gap-3">
                    <span>
                      <DateText value={v.date} format="date" /> · {v.company}, {shares(v.shares)}{' '}
                      shares
                    </span>
                    <span className="tabular-nums text-muted">{money(v.valueMinor, c)}</span>
                  </li>
                ))}
              </ul>
              {data.upcoming.length > 6 ? (
                <p className="mt-1 text-xs text-muted">and {data.upcoming.length - 6} more</p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {editing ? (
        <GrantDialog
          householdId={householdId}
          grant={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}

const OPTIONS = new Set<GrantTypeName>(['iso', 'nso', 'espp']);

/** A grant, from its letter: added, changed, or removed. */
function GrantDialog({
  householdId,
  grant,
  onClose,
}: {
  householdId: string;
  grant: EquityGrant | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [f, setF] = useState({
    type: (grant?.type ?? 'rsu') as GrantTypeName,
    company: grant?.company ?? '',
    ticker: grant?.ticker ?? '',
    shares: grant?.shares ?? '',
    grantDate: grant?.grantDate ?? '',
    strikePrice: grant?.strikePrice ?? '',
    price: grant?.price ?? '',
    vestStart: grant?.vestStart ?? '',
    cliffMonths: String(grant?.cliffMonths ?? 12),
    vestMonths: String(grant?.vestMonths ?? 48),
    frequency: grant?.frequency ?? 'monthly',
    shared: grant?.shared ?? false,
  });
  const set = (patch: Partial<typeof f>) => setF((was) => ({ ...was, ...patch }));
  const n = (s: string) => (s.trim() === '' ? null : Number(s));
  const url = `/api/v1/households/${householdId}/equity`;
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'investments'] });
    onClose();
  };
  const failed = (e: unknown) =>
    toast((e as ApiError).detail ?? (e as ApiError).title, { tone: 'error' });
  const save = useMutation({
    mutationFn: () => {
      const body: CreateGrant = {
        type: f.type,
        company: f.company.trim(),
        ticker: f.ticker.trim() || null,
        shares: Number(f.shares),
        grantDate: f.grantDate,
        strikePrice: OPTIONS.has(f.type) ? n(f.strikePrice) : null,
        price: n(f.price),
        vestStart: f.vestStart || f.grantDate,
        cliffMonths: Number(f.cliffMonths) || 0,
        vestMonths: Number(f.vestMonths),
        frequency: f.frequency,
        shared: f.shared,
      };
      return grant ? api('PATCH', `${url}/${grant.id}`, { body }) : api('POST', url, { body });
    },
    onSuccess: done,
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: () => api('DELETE', `${url}/${grant!.id}`),
    onSuccess: done,
    onError: failed,
  });
  const valid =
    f.company.trim() !== '' &&
    Number(f.shares) > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(f.grantDate) &&
    Number(f.vestMonths) >= 1 &&
    Number(f.cliffMonths || 0) <= Number(f.vestMonths);
  return (
    <Dialog
      title={grant ? `The ${grant.company} grant` : 'Add a grant'}
      size="lg"
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <Form
        className="space-y-3"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-muted">The numbers on the grant letter.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Type" value={f.type} onChange={(v) => set({ type: v as GrantTypeName })}>
            {GRANT_TYPES.map((t) => (
              <SelectItem key={t} id={t}>
                {GRANT_TYPE_LABELS[t]}
              </SelectItem>
            ))}
          </Select>
          <TextField
            label="Company"
            value={f.company}
            onChange={(company) => set({ company })}
            isRequired
            maxLength={120}
          />
          <TextField
            label="Ticker"
            description="When it’s listed: priced daily"
            value={f.ticker}
            onChange={(ticker) => set({ ticker })}
            maxLength={20}
          />
          <TextField
            label="Shares"
            value={f.shares}
            onChange={(v) => set({ shares: v })}
            inputMode="decimal"
            isRequired
          />
          <DatePicker
            label="Granted"
            value={f.grantDate || null}
            onChange={(d) => set({ grantDate: d ?? '' })}
            isRequired
          />
          {OPTIONS.has(f.type) ? (
            <TextField
              label={f.type === 'espp' ? 'Purchase price' : 'Strike price'}
              value={f.strikePrice}
              onChange={(strikePrice) => set({ strikePrice })}
              inputMode="decimal"
            />
          ) : null}
          <TextField
            label="Price per share"
            description={
              f.ticker ? 'Leave empty to use the daily close' : 'For a company with no ticker'
            }
            value={f.price}
            onChange={(price) => set({ price })}
            inputMode="decimal"
          />
          <DatePicker
            label="Vesting starts"
            description="Usually the grant date"
            value={f.vestStart || null}
            onChange={(d) => set({ vestStart: d ?? '' })}
          />
          <TextField
            label="Cliff, in months"
            value={f.cliffMonths}
            onChange={(cliffMonths) => set({ cliffMonths })}
            inputMode="numeric"
          />
          <TextField
            label="Vests over, in months"
            value={f.vestMonths}
            onChange={(vestMonths) => set({ vestMonths })}
            inputMode="numeric"
          />
          <Select
            label="Vests every"
            value={f.frequency}
            onChange={(v) => set({ frequency: v as typeof f.frequency })}
          >
            <SelectItem id="monthly">Month</SelectItem>
            <SelectItem id="quarterly">Quarter</SelectItem>
            <SelectItem id="yearly">Year</SelectItem>
          </Select>
        </div>
        <Switch isSelected={f.shared} onChange={(shared) => set({ shared })}>
          Show it to the household (they can’t change it)
        </Switch>
        <DialogActions>
          {grant ? (
            <Button
              variant="secondary"
              onPress={() => remove.mutate()}
              isPending={remove.isPending}
            >
              Remove it
            </Button>
          ) : null}
          <Button type="submit" isDisabled={!valid} isPending={save.isPending}>
            Save
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}
