// SPDX-License-Identifier: AGPL-3.0-or-later
import type { InvestmentsOverview, UpdateHoldingsInput } from '@fiscus/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  AmountInput,
  Button,
  DatePicker,
  Dialog,
  DialogActions,
  Form,
  Select,
  SelectItem,
  TextField,
  toast,
} from '../components/ui.js';

// Update holdings (#142): what an account entered by hand holds now, copied from the brokerage's
// positions page instead of entering each trade. Fiscus records each difference as a transfer in
// or out; prices then come daily. A fund no provider prices (a 401(k)'s trust, with no ticker)
// takes its unit price from the statement.

type Account = InvestmentsOverview['accounts'][number];
interface Row {
  securityId: string | null;
  ticker: string;
  name: string;
  /** What it holds now, as Fiscus has it ('' for a new row). */
  current: string;
  quantity: string;
  price: string;
}

const isNumber = (s: string) => /^\d+(\.\d+)?$/.test(s.trim());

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
    rows.push({
      securityId: h.security.id,
      ticker: h.security.ticker ?? '',
      name: h.security.name,
      current: p.quantity,
      quantity: p.quantity,
      price: '',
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
        positions.push({
          securityId: r.securityId,
          quantity: r.quantity.trim(),
          ...price,
        });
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
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState(accounts[0]!.id);
  const start = positionsOf(data, accountId);
  const [rows, setRows] = useState<Row[]>(start.rows);
  const [cash, setCash] = useState<number | null>(start.cashMinor);
  const [cashBefore, setCashBefore] = useState(start.cashMinor);
  const [date, setDate] = useState<string | null>(new Date().toISOString().slice(0, 10));
  const pick = (id: string) => {
    const next = positionsOf(data, id);
    setAccountId(id);
    setRows(next.rows);
    setCash(next.cashMinor);
    setCashBefore(next.cashMinor);
  };
  const edit = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const changes = changesOf(rows, cash, cashBefore);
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
      onClose();
    },
    onError: (e) => {
      const err = e as ApiError;
      toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
    },
  });
  const currency = data.currency;
  return (
    <Dialog title="Update holdings" isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <Form
        className="space-y-4"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-muted">
          Copy what the account holds from your brokerage. Fiscus records the differences, and
          prices come in daily. Set one to 0 to remove it.
        </p>
        {accounts.length > 1 ? (
          <Select label="Account" value={accountId} onChange={(v) => pick(String(v))}>
            {accounts.map((a) => (
              <SelectItem key={a.id} id={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </Select>
        ) : null}
        <DatePicker label="As of" value={date} onChange={setDate} />
        <ul className="space-y-3">
          {rows.map((r, i) => (
            <li key={r.securityId ?? `new-${i}`} className="space-y-2">
              {r.securityId ? (
                <p className="text-sm font-medium">
                  {r.ticker || r.name}
                  {r.ticker ? <span className="font-normal text-muted"> · {r.name}</span> : null}
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <TextField
                    label="Ticker"
                    description="Empty for a fund without one"
                    value={r.ticker}
                    onChange={(v) => edit(i, { ticker: v })}
                    maxLength={20}
                  />
                  <TextField
                    label="Name"
                    value={r.name}
                    onChange={(v) => edit(i, { name: v })}
                    maxLength={200}
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <TextField
                  label="Shares"
                  value={r.quantity}
                  onChange={(v) => edit(i, { quantity: v })}
                  inputMode="decimal"
                />
                {!r.ticker.trim() ? (
                  <TextField
                    label="Unit price"
                    description="From your statement"
                    value={r.price}
                    onChange={(v) => edit(i, { price: v })}
                    inputMode="decimal"
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          onPress={() =>
            setRows((rs) => [
              ...rs,
              { securityId: null, ticker: '', name: '', current: '', quantity: '', price: '' },
            ])
          }
        >
          Add a security
        </Button>
        <AmountInput label="Cash" currency={currency} value={cash} onChange={setCash} />
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            isPending={save.isPending}
            isDisabled={!date || !valid || changes === null}
          >
            Save
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}
