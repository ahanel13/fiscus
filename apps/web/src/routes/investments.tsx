// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  formatMoney,
  type Holding,
  INVESTMENT_TRANSACTION_TYPES,
  type InvestmentsOverview,
  type InvestmentTransactionType,
} from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { PieChart } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { TickerField } from './ticker-field.js';
import { UpdateHoldingsDialog } from './update-holdings.js';
import { householdQuery, membersQuery } from '../api/queries.js';
import { Allocation, Classify, classLabel } from './investments-allocation.js';
import { EmptyState } from '../components/EmptyState.js';
import { PageHeader } from '../components/PageHeader.js';
import {
  Badge,
  Button,
  Card,
  DatePicker,
  DateText,
  Dialog,
  DialogActions,
  Form,
  LoadingRegion,
  Select,
  SelectItem,
  Skeleton,
  TextField,
  toast,
  useToday,
} from '../components/ui.js';

// Investments, step 1 (#87, #142, investments walkthrough §1): holdings merged by security across
// the accounts you can see (I1), cost basis or "—" when it isn't known (I4), where each is held,
// and trades entered by hand on accounts with no bank connection. Performance, prices and
// allocation come with the next steps.

type Data<T> = { data: T };

export const investmentsQuery = (householdId: string) =>
  queryOptions({
    queryKey: ['households', householdId, 'investments'],
    queryFn: async () =>
      (await api<Data<InvestmentsOverview>>('GET', `/api/v1/households/${householdId}/investments`))
        .data,
  });

export const TYPE_LABELS: Record<InvestmentTransactionType, string> = {
  buy: 'Buy',
  sell: 'Sell',
  dividend: 'Dividend',
  interest: 'Interest',
  split: 'Split',
  fee: 'Fee',
  transfer_in: 'Transfer in',
  transfer_out: 'Transfer out',
  cash: 'Cash in or out',
  other: 'Other',
};

const money = (minor: number | null, currency: string) =>
  minor === null ? '—' : formatMoney(minor, currency);
const qty = (q: string) => Number(q).toLocaleString(undefined, { maximumFractionDigits: 6 });

export function InvestmentsPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const data = useQuery(investmentsQuery(householdId)).data;
  const [classifying, setClassifying] = useState<Holding | null>(null);
  const [adding, setAdding] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [pricing, setPricing] = useState<Holding | null>(null);
  if (!data) {
    return (
      <LoadingRegion label="Loading investments">
        <Skeleton className="h-40" />
      </LoadingRegion>
    );
  }
  const manual = data.accounts.filter((a) => a.manual && a.yours);
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 md:px-8 md:py-10">
      <PageHeader
        title="Investments"
        showLens={false}
        members={members}
        action={
          manual.length > 0 ? (
            <div className="flex gap-2">
              <Button variant="secondary" onPress={() => setAdding(true)}>
                Add a trade
              </Button>
              <Button onPress={() => setUpdating(true)}>Update holdings</Button>
            </div>
          ) : undefined
        }
      />
      {data.accounts.length === 0 ? (
        <EmptyState icon={PieChart} title="No investment accounts yet">
          Connect a brokerage, or add an investment account by hand under Accounts and enter its
          trades here.
        </EmptyState>
      ) : (
        <>
          <Card>
            <p className="text-sm text-muted">Value now</p>
            <p className="text-3xl font-semibold tabular-nums">
              {formatMoney(data.totalMinor, data.currency)}
            </p>
            <ul className="mt-3 divide-y divide-border text-sm">
              {data.accounts.map((a) => (
                <li key={a.id}>
                  {/* Each opens the account's own page: its holdings, activity and balances. */}
                  <Link
                    to={`/h/${householdId}/accounts/${a.id}`}
                    className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1 truncate">{a.name}</span>
                    {a.detail ? null : <Badge>Balance only</Badge>}
                    {a.manual ? <Badge>By hand</Badge> : null}
                    <span className="tabular-nums">{money(a.balanceMinor, data.currency)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <Allocation
            overview={data}
            members={members}
            you={household?.you.memberId ?? ''}
            onClassify={setClassifying}
          />
          <Card>
            <h2 className="mb-3 font-semibold">Holdings</h2>
            {data.holdings.length === 0 ? (
              <p className="text-sm text-muted">
                Nothing held yet that you can see. Trades you enter, and holdings your bank sends,
                show here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Security</th>
                      <th className="py-2 pr-3 text-right font-medium">Quantity</th>
                      <th className="py-2 pr-3 text-right font-medium">Price</th>
                      <th className="py-2 pr-3 text-right font-medium">Value</th>
                      <th className="py-2 pr-3 text-right font-medium">Cost basis</th>
                      <th className="py-2 text-right font-medium">Gain</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.holdings.map((h) => (
                      <tr key={h.security.id} className="align-top">
                        <td className="py-2 pr-3">
                          <span className="font-medium">
                            {h.security.ticker ?? h.security.name}
                          </span>
                          {h.security.ticker ? (
                            <span className="block text-muted">{h.security.name}</span>
                          ) : null}
                          {household?.you.role === 'viewer' ? (
                            <span className="block text-xs text-muted">{classLabel(h)}</span>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="-ml-2 h-auto min-h-0 px-2 py-0.5 text-xs font-normal text-muted underline decoration-dotted underline-offset-2"
                              onPress={() => setClassifying(h)}
                              aria-label={`${classLabel(h)}: change what ${h.security.ticker ?? h.security.name} is`}
                            >
                              {classLabel(h)}
                            </Button>
                          )}
                          <span className="block text-xs text-muted">
                            {h.positions
                              .map((p) => `${p.accountName}: ${qty(p.quantity)}`)
                              .join(' · ')}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{qty(h.quantity)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {h.security.type === 'cash'
                            ? ''
                            : h.price === null
                              ? '—'
                              : formatMoney(Math.round(Number(h.price) * 100), h.security.currency)}
                          {h.priceAsOf ? (
                            <span className="block text-xs text-muted">
                              {h.priceSource === 'manual' ? 'Set by hand, ' : ''}
                              <DateText value={h.priceAsOf} />
                            </span>
                          ) : null}
                          {h.security.type === 'cash' ? null : (
                            <Button
                              size="sm"
                              variant="ghost"
                              onPress={() => setPricing(h)}
                              aria-label={`Set a price for ${h.security.ticker ?? h.security.name}`}
                            >
                              Set a price
                            </Button>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {money(h.valueMinor, h.security.currency)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {money(h.costBasisMinor, h.security.currency)}
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {money(h.gainMinor, h.security.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
      {classifying ? (
        <Classify
          householdId={householdId}
          holding={classifying}
          onClose={() => setClassifying(null)}
        />
      ) : null}
      {pricing ? (
        <SetPrice householdId={householdId} holding={pricing} onClose={() => setPricing(null)} />
      ) : null}
      {updating ? (
        <UpdateHoldingsDialog
          householdId={householdId}
          data={data}
          accounts={manual}
          onClose={() => setUpdating(false)}
        />
      ) : null}
      {adding ? (
        <AddTrade householdId={householdId} accounts={manual} onClose={() => setAdding(false)} />
      ) : null}
    </div>
  );
}

function AddTrade({
  householdId,
  accounts,
  onClose,
}: {
  householdId: string;
  accounts: InvestmentsOverview['accounts'];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState(accounts[0]!.id);
  const [type, setType] = useState<InvestmentTransactionType>('buy');
  // The household's today, not UTC's: in the evening behind UTC that's still today (#580).
  const today = useToday();
  const [date, setDate] = useState<string | null>(today);
  const [ticker, setTicker] = useState('');
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api(
        'POST',
        `/api/v1/households/${householdId}/accounts/${accountId}/investment-transactions`,
        {
          body: {
            date,
            type,
            security: { ticker: ticker.trim() || undefined, name: name.trim() || ticker.trim() },
            ...(quantity ? { quantity } : {}),
            ...(price ? { price } : {}),
          },
        },
      ),
    onSuccess: async () => {
      toast('Added.');
      await queryClient.invalidateQueries({ queryKey: ['households', householdId] });
      onClose();
    },
    onError: (e) => {
      const err = e as ApiError;
      toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
    },
  });
  return (
    <Dialog title="Add a trade" isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <Form
        className="space-y-3"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Select label="Account" value={accountId} onChange={(v) => setAccountId(String(v))}>
          {accounts.map((a) => (
            <SelectItem key={a.id} id={a.id}>
              {a.name}
            </SelectItem>
          ))}
        </Select>
        <Select label="What" value={type} onChange={(v) => setType(v as InvestmentTransactionType)}>
          {INVESTMENT_TRANSACTION_TYPES.map((t) => (
            <SelectItem key={t} id={t}>
              {TYPE_LABELS[t]}
            </SelectItem>
          ))}
        </Select>
        <DatePicker label="Date" value={date} onChange={setDate} />
        <TickerField
          householdId={householdId}
          label="Ticker"
          value={ticker}
          onChange={setTicker}
          onPick={(p) => {
            setTicker(p.ticker);
            setName(p.name);
          }}
        />
        <TextField
          label="Name (optional with a ticker)"
          value={name}
          onChange={setName}
          maxLength={200}
        />
        <TextField
          label={type === 'split' ? 'Ratio' : 'Quantity'}
          value={quantity}
          onChange={setQuantity}
          inputMode="decimal"
        />
        <TextField label="Price" value={price} onChange={setPrice} inputMode="decimal" />
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            isPending={add.isPending}
            isDisabled={!date || !(ticker.trim() || name.trim())}
          >
            Add
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}

/** A price set by hand (I16): it wins until it's cleared, for everyone in the household. */
function SetPrice({
  householdId,
  holding,
  onClose,
}: {
  householdId: string;
  holding: Holding;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [price, setPrice] = useState(holding.price ?? '');
  const url = `/api/v1/households/${householdId}/securities/${holding.security.id}/price`;
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'investments'] });
    onClose();
  };
  const failed = (e: unknown) => toast((e as ApiError).title, { tone: 'error' });
  const save = useMutation({
    mutationFn: () => api('PUT', url, { body: { price } }),
    onSuccess: done,
    onError: failed,
  });
  const clear = useMutation({
    mutationFn: () => api('DELETE', url),
    onSuccess: done,
    onError: failed,
  });
  return (
    <Dialog
      title={`Set a price for ${holding.security.ticker ?? holding.security.name}`}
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
        <p className="text-sm text-muted">
          It’s used instead of any fetched price until you clear it, for everyone in the household.
        </p>
        <TextField label="Price" value={price} onChange={setPrice} inputMode="decimal" isRequired />
        <DialogActions>
          {holding.priceSource === 'manual' ? (
            <Button variant="secondary" onPress={() => clear.mutate()}>
              Clear it
            </Button>
          ) : null}
          <Button
            type="submit"
            isPending={save.isPending}
            isDisabled={!/^\d+(\.\d+)?$/.test(price)}
          >
            Save
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}
