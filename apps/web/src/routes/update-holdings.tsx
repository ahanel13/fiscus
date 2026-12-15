// SPDX-License-Identifier: AGPL-3.0-or-later
import { formatMoney, type InvestmentsOverview, type UpdateHoldingsInput } from '@fiscus/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  AmountInput,
  Button,
  DatePicker,
  Dialog,
  Form,
  SegmentedControl,
  Select,
  SelectItem,
  TextField,
  toast,
} from '../components/ui.js';
import { ImportStatementForm } from './import-statement.js';
import { TickerField } from './ticker-field.js';

// Update holdings (#142): what an account entered by hand holds now, copied from the brokerage's
// positions page instead of entering each trade. Edited as the holdings table itself: a row per
// security, its shares, and for a fund no provider prices (a 401(k)'s trust, with no ticker) its
// unit price from the statement; cash on its own row. Fiscus records each difference as a
// transfer in or out; prices then come daily.

type Account = InvestmentsOverview['accounts'][number];
export interface Row {
  key: string;
  securityId: string | null;
  ticker: string;
  name: string;
  /** What it holds now, as Fiscus has it ('' for a new row). */
  current: string;
  quantity: string;
  price: string;
  /** Its price as Fiscus has it, for a security that's priced already. */
  priceLabel: string | null;
}

const isNumber = (s: string) => /^\d+(\.\d+)?$/.test(s.trim());
let nextKey = 0;
const blank = (): Row => ({
  key: `new-${nextKey++}`,
  securityId: null,
  ticker: '',
  name: '',
  current: '',
  quantity: '',
  price: '',
  priceLabel: null,
});

/** The account's positions, its cash apart. */
export function positionsOf(data: InvestmentsOverview, accountId: string) {
  const rows: Row[] = [];
  let cashMinor = 0;
  for (const h of data.holdings) {
    const p = h.positions.find((x) => x.accountId === accountId);
    if (!p) continue;
    if (h.security.type === 'cash') {
      cashMinor = p.valueMinor ?? 0;
      continue;
    }
    if (Number(p.quantity) === 0) continue;
    rows.push({
      key: h.security.id,
      securityId: h.security.id,
      ticker: h.security.ticker ?? '',
      name: h.security.name,
      current: p.quantity,
      quantity: p.quantity,
      price: '',
      priceLabel:
        h.price === null
          ? null
          : formatMoney(Math.round(Number(h.price) * 100), h.security.currency),
    });
  }
  return { rows, cashMinor };
}

/** What changed, as the API takes it; null when nothing did. */
export function changesOf(rows: Row[], cashMinor: number | null, cashBefore: number) {
  const positions: NonNullable<UpdateHoldingsInput['positions']> = [];
  for (const r of rows) {
    const price = isNumber(r.price) && !r.ticker ? { price: r.price.trim() } : {};
    if (r.securityId) {
      if (r.quantity.trim() !== r.current || 'price' in price) {
        positions.push({ securityId: r.securityId, quantity: r.quantity.trim(), ...price });
      }
    } else if (r.ticker.trim() || r.name.trim()) {
      positions.push({
        security: {
          ...(r.ticker.trim() ? { ticker: r.ticker.trim().toUpperCase() } : {}),
          name: r.name.trim() || r.ticker.trim().toUpperCase(),
        },
        quantity: r.quantity.trim(),
        ...price,
      });
    }
  }
  const cash = cashMinor !== null && cashMinor !== cashBefore ? { cashMinor } : {};
  return positions.length || 'cashMinor' in cash ? { positions, ...cash } : null;
}

const grid =
  'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2rem] gap-x-2 gap-y-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_2rem] sm:items-center';

/**
 * An account's holdings, editable in place: shares on each row, a unit price where nothing else
 * prices it, cash on its own row, and Add a security for a new one.
 */
export function HoldingsEditor({
  householdId,
  data,
  accountId,
  currency,
  onDone,
  onCancel,
}: {
  householdId: string;
  data: InvestmentsOverview;
  accountId: string;
  currency: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [start] = useState(() => positionsOf(data, accountId));
  const [rows, setRows] = useState<Row[]>(() => (start.rows.length ? start.rows : [blank()]));
  const [cash, setCash] = useState<number | null>(start.cashMinor);
  const [date, setDate] = useState<string | null>(new Date().toISOString().slice(0, 10));
  const edit = (key: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const changes = changesOf(rows, cash, start.cashMinor);
  const valid = rows.every(
    (r) =>
      (!r.securityId && !r.ticker.trim() && !r.name.trim()) ||
      (isNumber(r.quantity) && (r.price.trim() === '' || isNumber(r.price))),
  );
  const save = useMutation({
    mutationFn: () =>
      api<{ data: { transfers: number } }>(
        'PUT',
        `/api/v1/households/${householdId}/accounts/${accountId}/holdings`,
        { body: { ...changes, ...(date ? { date } : {}) } },
      ),
    onSuccess: async () => {
      toast('Holdings updated.');
      await queryClient.invalidateQueries({ queryKey: ['households', householdId] });
      onDone();
    },
    onError: (e) => {
      const err = e as ApiError;
      toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
    },
  });
  return (
    <Form
      className="space-y-3"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className={`${grid} text-xs font-medium text-muted`} aria-hidden>
        <span className="col-span-3 sm:col-span-1">Security</span>
        <span className="hidden sm:block">Shares</span>
        <span className="hidden sm:block">Unit price</span>
      </div>
      <ul className="divide-y divide-border">
        {rows.map((r) => {
          const label = r.securityId ? r.ticker || r.name : 'new security';
          const removed = r.securityId !== null && r.quantity.trim() === '0';
          return (
            <li key={r.key} className={`${grid} py-2`}>
              <div className="col-span-3 min-w-0 sm:col-span-1">
                {r.securityId ? (
                  <p className={removed ? 'text-muted line-through' : ''}>
                    <span className="font-medium">{r.ticker || r.name}</span>
                    {r.ticker ? <span className="block text-xs text-muted">{r.name}</span> : null}
                  </p>
                ) : (
                  <div className="flex gap-2">
                    <TickerField
                      householdId={householdId}
                      className="w-32 shrink-0"
                      value={r.ticker}
                      onChange={(v) => edit(r.key, { ticker: v })}
                      onPick={(p) => edit(r.key, { ticker: p.ticker, name: p.name })}
                    />
                    <TextField
                      aria-label="Name"
                      placeholder={r.ticker.trim() ? 'Name (optional)' : 'Name'}
                      className="min-w-0 flex-1"
                      value={r.name}
                      onChange={(v) => edit(r.key, { name: v })}
                      maxLength={200}
                    />
                  </div>
                )}
              </div>
              <TextField
                aria-label={`Shares of ${label}`}
                placeholder="Shares"
                value={r.quantity}
                onChange={(v) => edit(r.key, { quantity: v })}
                inputMode="decimal"
                inputClassName="text-right tabular-nums"
              />
              {r.ticker.trim() ? (
                <span className="truncate text-right text-sm text-muted tabular-nums">
                  {r.priceLabel ?? 'Priced daily'}
                </span>
              ) : (
                <TextField
                  aria-label={`Unit price of ${label}, from your statement`}
                  placeholder={r.priceLabel ?? 'Unit price'}
                  value={r.price}
                  onChange={(v) => edit(r.key, { price: v })}
                  inputMode="decimal"
                  inputClassName="text-right tabular-nums"
                />
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={r.securityId ? `Remove ${label}` : 'Remove this row'}
                onPress={() =>
                  r.securityId
                    ? edit(r.key, { quantity: removed ? r.current : '0' })
                    : setRows((rs) => rs.filter((x) => x.key !== r.key))
                }
              >
                <X aria-hidden className="size-4" />
              </Button>
            </li>
          );
        })}
        <li className={`${grid} py-2`}>
          <span className="col-span-3 font-medium sm:col-span-1">Cash</span>
          <AmountInput
            aria-label="Cash"
            className="col-span-2"
            currency={currency}
            value={cash}
            onChange={setCash}
          />
        </li>
      </ul>
      <Button variant="secondary" size="sm" onPress={() => setRows((rs) => [...rs, blank()])}>
        Add a security
      </Button>
      <p className="text-xs text-muted">
        Copy it from your brokerage. A fund without a ticker takes its unit price from your
        statement; ✕ removes one.
      </p>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <DatePicker label="As of" value={date} onChange={setDate} className="w-44" />
        <div className="flex gap-2">
          <Button variant="secondary" onPress={onCancel}>
            Cancel
          </Button>
          <Button
            type="submit"
            isPending={save.isPending}
            isDisabled={!date || !valid || changes === null}
          >
            Save
          </Button>
        </div>
      </div>
    </Form>
  );
}

/** Update holdings from the Investments page: the same table, for one of your accounts. */
export function UpdateHoldingsDialog({
  householdId,
  data,
  accounts,
  onClose,
}: {
  householdId: string;
  data: InvestmentsOverview;
  accounts: Account[];
  onClose: () => void;
}) {
  const [accountId, setAccountId] = useState(accounts[0]!.id);
  // Typed in, as the positions page shows them, or read from the brokerage's files (#142).
  const [how, setHow] = useState<'type' | 'file'>('type');
  return (
    <Dialog
      title="Update holdings"
      size="lg"
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <div className="space-y-4">
        {accounts.length > 1 ? (
          <Select label="Account" value={accountId} onChange={(v) => setAccountId(String(v))}>
            {accounts.map((a) => (
              <SelectItem key={a.id} id={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </Select>
        ) : null}
        <SegmentedControl
          aria-label="How"
          options={[
            { value: 'type', label: 'Type them in' },
            { value: 'file', label: 'From a file' },
          ]}
          value={how}
          onChange={setHow}
        />
        {how === 'file' ? (
          <ImportStatementForm
            key={accountId}
            householdId={householdId}
            accountId={accountId}
            onDone={onClose}
            onCancel={onClose}
          />
        ) : (
          <HoldingsEditor
            key={accountId}
            householdId={householdId}
            data={data}
            accountId={accountId}
            currency={data.currency}
            onDone={onClose}
            onCancel={onClose}
          />
        )}
      </div>
    </Dialog>
  );
}
