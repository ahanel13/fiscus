// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type Benchmark,
  BENCHMARKS,
  DEFAULT_BENCHMARK,
  formatMoney,
  type Holding,
  INVESTMENT_TRANSACTION_TYPES,
  type InvestmentPerformance,
  type InvestmentsOverview,
  type InvestmentTransactionType,
} from '@fiscus/shared';
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { PieChart, Plus, RefreshCw } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { TickerField } from './ticker-field.js';
import { UpdateHoldingsDialog } from './update-holdings.js';
import { householdQuery, membersQuery, preferencesQuery } from '../api/queries.js';
import { Amount } from '../components/Amount.js';
import { Allocation, Classify, classLabel } from './investments-allocation.js';
import { Equity } from './equity.js';
import { EmptyState } from '../components/EmptyState.js';
import { PerformanceChart } from '../components/PerformanceChart.js';
import { rangeParams, type RangeSelection, selectionLabel } from '../lib/ranges.js';
import { type RangeState, useRange } from '../lib/use-range.js';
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
// and trades entered by hand on accounts with no bank connection. Performance over a range (#144,
// I2, I3): what was put in and what the market did, and the time- and money-weighted returns.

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

export const performanceQuery = (
  householdId: string,
  selection: RangeSelection,
  accountId?: string,
  benchmark?: Benchmark | null,
) =>
  queryOptions({
    queryKey: [
      'households',
      householdId,
      'investments',
      'performance',
      selection,
      accountId ?? null,
      benchmark ?? null,
    ],
    queryFn: async () => {
      const params = rangeParams(selection);
      if (accountId) params.set('accountId', accountId);
      if (benchmark) params.set('benchmark', benchmark);
      return (
        await api<Data<InvestmentPerformance>>(
          'GET',
          `/api/v1/households/${householdId}/investments/performance?${params}`,
        )
      ).data;
    },
  });

const percent = (r: number) =>
  r.toLocaleString(undefined, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  });

/** Each person's benchmark choice (#147), in their preferences. */
export const BENCHMARK_PREF = 'investments:benchmark';

/** How long from one day through another, as a person says it: "9 months", "2.3 years". */
export function heldFor(from: string, to: string): string {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (days < 45) return days === 1 ? '1 day' : `${days} days`;
  if (days < 365) {
    const months = Math.round(days / 30.44);
    return months === 1 ? '1 month' : `${months} months`;
  }
  const years = Math.round((days / 365.25) * 10) / 10;
  return years === 1 ? '1 year' : `${years} years`;
}

const money = (minor: number | null, currency: string) =>
  minor === null ? '—' : formatMoney(minor, currency);
const qty = (q: string) => Number(q).toLocaleString(undefined, { maximumFractionDigits: 6 });

export function InvestmentsPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const data = useQuery(investmentsQuery(householdId)).data;
  const range = useRange(household, 'investments', 'last_12m');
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
        range={range}
        showLens={false}
        members={members}
        action={
          manual.length > 0 ? (
            // Icons on a phone, so the range keeps its row, as on Accounts.
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="px-2.5 sm:px-3.5"
                onPress={() => setAdding(true)}
              >
                <Plus aria-hidden className="size-4 sm:hidden" />
                <span className="sr-only sm:not-sr-only">Add a trade</span>
              </Button>
              <Button className="px-2.5 sm:px-3.5" onPress={() => setUpdating(true)}>
                <RefreshCw aria-hidden className="size-4 sm:hidden" />
                <span className="sr-only sm:not-sr-only">Update holdings</span>
              </Button>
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
          <Performance householdId={householdId} range={range} />
          <Allocation
            householdId={householdId}
            canEdit={household.you.role !== 'viewer'}
            overview={data}
            members={members}
            you={household.you.memberId}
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
                          {household.you.role === 'viewer' ? (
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
      {/* Equity from work (#149): beside what's held, whether or not there are accounts yet. */}
      <Equity householdId={householdId} canAdd={household.you.role !== 'viewer'} />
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

/**
 * How the accounts did over the range (#144, walkthrough §1): the change split into what was put
 * in and what the market did (I3), the time-weighted return with the money-weighted beside it
 * (I2), and the value chart.
 */
export function Performance({
  householdId,
  range,
  accountId,
}: {
  householdId: string;
  range: RangeState;
  /** One account's, on its own page (#144); every account's in view otherwise. */
  accountId?: string;
}) {
  // What to compare with (#147), each person's own: VT until they choose, or none.
  const queryClient = useQueryClient();
  const prefs = useQuery(preferencesQuery(householdId)).data;
  const chosen = prefs?.[BENCHMARK_PREF] as Benchmark | 'none' | undefined;
  const benchmark =
    chosen === 'none' ? null : chosen && chosen in BENCHMARKS ? chosen : DEFAULT_BENCHMARK;
  const choose = useMutation({
    mutationFn: (value: Benchmark | 'none') =>
      api('PUT', `/api/v1/households/${householdId}/preferences/${BENCHMARK_PREF}`, {
        body: { value },
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['households', householdId, 'preferences'] }),
  });
  const query = useQuery({
    ...performanceQuery(householdId, range.selection, accountId, benchmark),
    placeholderData: keepPreviousData,
  });
  const p = query.data;
  if (!p) {
    return query.isError ? (
      <Card>
        <p className="text-sm text-muted">Performance couldn’t be worked out just now.</p>
      </Card>
    ) : (
      <LoadingRegion label="Loading performance">
        <Skeleton className="h-64" />
      </LoadingRegion>
    );
  }
  const change = p.endValueMinor - p.startValueMinor;
  // The returns are over the time measured: from the first day held, when the range starts
  // before it.
  const clipped = p.measuredFrom > p.range.from;
  const span = heldFor(p.measuredFrom, p.range.to);
  const yearly = p.annualized;
  const left = p.leftOut.balanceOnly + p.leftOut.otherCurrency + p.leftOut.noHoldings;
  const why = [
    p.leftOut.noHoldings > 0 ? 'with no holdings entered' : null,
    p.leftOut.balanceOnly > 0 ? 'shared with you as a balance only' : null,
    p.leftOut.otherCurrency > 0 ? `in another currency than ${p.currency}` : null,
  ]
    .filter(Boolean)
    .join(', or ');
  // Only holdings say what was put in: with none, there's nothing to work out.
  if (p.series.every((x) => x.valueMinor === 0 && x.contributedMinor === 0)) {
    return (
      <Card>
        <h2 className="font-semibold">Performance</h2>
        <p className="mt-2 text-sm text-muted">
          Performance is worked out from holdings, so it knows what you put in. Enter what an
          account holds with Update holdings, or its trades, and it shows here.
          {left > 0
            ? ` Not counted: ${left === 1 ? 'one account' : `${left} accounts`} ${why}.`
            : ''}
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Performance</h2>
        <span className="text-sm text-muted">
          {clipped ? (
            <>
              Since you first held, <DateText value={p.measuredFrom} format="date" />
            </>
          ) : (
            selectionLabel(range.selection)
          )}
          {` · ${span}`}
        </span>
      </div>
      <dl className="mt-3 grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-sm text-muted">Change in value</dt>
          <dd className="text-xl font-semibold tabular-nums">
            <Amount minor={change} currency={p.currency} kind="balance" />
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted">What you put in</dt>
          <dd className="text-xl font-semibold tabular-nums">
            <Amount minor={p.contributedMinor} currency={p.currency} kind="balance" />
          </dd>
          <dd className="text-xs text-muted">Money in, less money taken out</dd>
        </div>
        <div>
          <dt className="text-sm text-muted">What the market did</dt>
          <dd className="text-xl font-semibold tabular-nums">
            <Amount minor={p.marketMinor} currency={p.currency} kind="balance" />
          </dd>
          {p.incomeMinor !== 0 ? (
            <dd className="text-xs text-muted">
              Including <Amount minor={p.incomeMinor} currency={p.currency} kind="balance" /> of
              dividends and interest
            </dd>
          ) : null}
          {p.realizedMinor !== 0 || p.realizedUnknown > 0 ? (
            <dd className="text-xs text-muted">
              {p.realizedMinor !== 0 ? (
                <>
                  <Amount minor={p.realizedMinor} currency={p.currency} kind="balance" /> realized
                  by sells
                </>
              ) : null}
              {p.realizedUnknown > 0
                ? `${p.realizedMinor !== 0 ? '; ' : ''}${p.realizedUnknown} ${
                    p.realizedUnknown === 1 ? 'sell' : 'sells'
                  } with no known cost`
                : null}
            </dd>
          ) : null}
        </div>
      </dl>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-muted">Return</dt>
          <dd className="text-xl font-semibold tabular-nums">
            {p.timeWeighted === null ? '—' : percent(p.timeWeighted)}
            {yearly?.timeWeighted != null ? (
              <span className="ml-2 text-sm font-normal text-muted">
                {percent(yearly.timeWeighted)} a year
              </span>
            ) : null}
          </dd>
          <dd className="text-xs text-muted">
            Time-weighted: what the investments did, whatever you added or took out.
          </dd>
          <dd className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
            <Select
              aria-label="Compared with"
              value={benchmark ?? 'none'}
              onChange={(v) => choose.mutate(String(v) as Benchmark | 'none')}
              triggerClassName="h-7 min-w-0 px-2 text-xs"
            >
              {[
                ...(Object.keys(BENCHMARKS) as Benchmark[]).map((b) => (
                  <SelectItem key={b} id={b}>
                    {BENCHMARKS[b].label}
                  </SelectItem>
                )),
                <SelectItem key="none" id="none">
                  No comparison
                </SelectItem>,
              ]}
            </Select>
            {benchmark === null ? null : p.benchmark ? (
              <span>
                did <span className="font-medium text-fg">{percent(p.benchmark.return)}</span>
                {p.benchmark.from > p.measuredFrom ? (
                  <>
                    {' '}
                    since <DateText value={p.benchmark.from} format="date" />, when its prices start
                  </>
                ) : (
                  ' over the same days'
                )}
              </span>
            ) : (
              <span>
                has no prices yet: they’re collected daily once the server has a price provider
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted">Your return</dt>
          <dd className="text-xl font-semibold tabular-nums">
            {p.moneyWeighted === null ? '—' : percent(p.moneyWeighted)}
            {yearly?.moneyWeighted != null ? (
              <span className="ml-2 text-sm font-normal text-muted">
                {percent(yearly.moneyWeighted)} a year
              </span>
            ) : null}
          </dd>
          <dd className="text-xs text-muted">
            Money-weighted: what your money earned, the timing of what you put in included.
          </dd>
        </div>
      </dl>
      <div className="mt-4">
        <PerformanceChart
          series={p.series}
          from={p.measuredFrom}
          to={p.range.to}
          currency={p.currency}
        />
      </div>
      {left > 0 ? (
        <p className="mt-2 text-xs text-muted">
          {left === 1 ? 'One account isn’t' : `${left} accounts aren’t`} counted here: {why}.
          {p.leftOut.noHoldings > 0
            ? ' Without holdings, what you put in isn’t known, only the balance.'
            : null}
        </p>
      ) : null}
    </Card>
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
