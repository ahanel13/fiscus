// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type DepartureStatement,
  formatMoney,
  type HistoryCopy,
  historyFingerprint,
} from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { api, type ApiError } from '../api/client.js';
import { ReauthCancelled, useRecentAuth } from '../components/RecentAuth.js';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DateText,
  DialogTrigger,
  LoadingRegion,
  Skeleton,
  toast,
} from '../components/ui.js';

// The read-only copy a departure takes (#257, ADR 0012 §Departures item 2, budgeting walkthrough
// D38): what you could see in a household you left, on the day you left. Its accounts are read-only
// accounts in a group named after that household; the rest is shown here as a statement.

type Data<T> = { data: T };

export const historyCopiesQuery = (householdId: string) =>
  queryOptions({
    queryKey: ['households', householdId, 'history-copies'],
    queryFn: async () =>
      (await api<Data<HistoryCopy[]>>('GET', `/api/v1/households/${householdId}/history-copies`))
        .data,
  });

const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

export function HistoryCopiesPage() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const copies = useQuery(historyCopiesQuery(householdId));
  if (!copies.data) {
    return (
      <LoadingRegion label="Loading what you kept">
        <Skeleton className="h-40" />
      </LoadingRegion>
    );
  }
  return (
    <>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">From households you left</h2>
        <p className="text-sm text-muted">
          When you leave a household, you keep a read-only copy of what you could see there, as it
          was that day. Nobody can change it, you included. You can delete it.
        </p>
      </div>
      {copies.data.length === 0 ? (
        <Card>
          <p className="text-sm text-muted">You haven’t left a household with Fiscus.</p>
        </Card>
      ) : (
        copies.data.map((c) => <HistoryCopyCard key={c.id} householdId={householdId} copy={c} />)
      )}
    </>
  );
}

function HistoryCopyCard({ householdId, copy }: { householdId: string; copy: HistoryCopy }) {
  const s = copy.statement;
  const money = (minor: number) => formatMoney(minor, s.currency);
  return (
    <section aria-labelledby={`copy-${copy.id}`} className="space-y-4">
      <Card className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={`copy-${copy.id}`} className="font-semibold">
            From {copy.fromHouseholdName}
          </h3>
          <span className="text-sm text-muted">
            As of <DateText value={copy.asOf} />
          </span>
        </div>
        <div>
          <h4 className="mb-1 text-sm font-medium">Accounts</h4>
          {copy.accounts.length === 0 ? (
            <p className="text-sm text-muted">No accounts you could see, other than your own.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {copy.accounts.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                  <Link
                    to={`/h/${householdId}/accounts/${a.id}`}
                    className="font-medium text-accent-text"
                  >
                    {a.name}
                  </Link>
                  <span className="text-muted">
                    {a.transactionCount === 0
                      ? 'Balances only'
                      : `${a.transactionCount.toLocaleString()} transactions`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-xs text-muted">
            Closed and read-only, and not in your net worth or budgets. Search and the transaction
            list include them.
          </p>
        </div>
        <p className="text-xs text-muted">
          The household’s activity history was at entry {s.activityHead.seq.toLocaleString()},
          fingerprint{' '}
          <code className="font-mono whitespace-nowrap">
            {historyFingerprint(s.activityHead.hash)}
          </code>
          . Kept here, it shows what that history said then.
        </p>
      </Card>
      <SettleUp s={s} money={money} />
      {s.budget ? <Budget budget={s.budget} money={money} /> : null}
      {s.goals.length > 0 ? <Goals goals={s.goals} money={money} /> : null}
      {s.purchases.length > 0 ? <Purchases purchases={s.purchases} money={money} /> : null}
      <DeleteCopy householdId={householdId} copy={copy} />
    </section>
  );
}

type Money = (minor: number) => string;

function SettleUp({ s, money }: { s: DepartureStatement; money: Money }) {
  const { settlements, finalBalances } = s.settleUp;
  return (
    <Card className="space-y-3">
      <h4 className="font-semibold">Settle-up</h4>
      {finalBalances.length === 0 ? (
        <p className="text-sm text-muted">You were even with everyone when you left.</p>
      ) : (
        <ul className="list-disc pl-5 text-sm">
          {finalBalances.map((b) => (
            <li key={b.memberId}>
              {b.amountMinor > 0
                ? `${b.displayName} owed you ${formatMoney(b.amountMinor, b.currency)}`
                : `You owed ${b.displayName} ${formatMoney(-b.amountMinor, b.currency)}`}
            </li>
          ))}
        </ul>
      )}
      {settlements.length > 0 ? (
        <ul className="divide-y divide-border text-sm">
          {settlements.map((p, i) => (
            <li key={i} className="flex justify-between gap-3 py-1.5">
              <span>
                <DateText value={p.date} /> · {p.from} paid {p.to}
              </span>
              <span className="tabular-nums">{money(p.amountMinor)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function Budget({
  budget,
  money,
}: {
  budget: NonNullable<DepartureStatement['budget']>;
  money: Money;
}) {
  return (
    <Card className="space-y-2">
      <h4 className="font-semibold">{budget.name}</h4>
      <p className="text-sm text-muted">Each month as the budget showed it.</p>
      {[...budget.months].reverse().map((m) => (
        <details key={m.month} className="rounded-lg border border-border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">{monthLabel(m.month)}</summary>
          {m.lines.length === 0 ? (
            <p className="py-2 text-sm text-muted">Nothing budgeted or spent.</p>
          ) : (
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th className="py-1 font-medium">Category</th>
                  <th className="py-1 text-right font-medium">Budgeted</th>
                  <th className="py-1 text-right font-medium">Spent</th>
                </tr>
              </thead>
              <tbody>
                {m.lines.map((l) => (
                  <tr key={`${l.group}/${l.category}`} className="border-t border-border">
                    <td className="py-1">{l.category}</td>
                    <td className="py-1 text-right tabular-nums">
                      {l.budgetedMinor === null ? '—' : money(l.budgetedMinor)}
                    </td>
                    <td className="py-1 text-right tabular-nums">{money(l.spentMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </details>
      ))}
    </Card>
  );
}

function Goals({ goals, money }: { goals: DepartureStatement['goals']; money: Money }) {
  return (
    <Card className="space-y-3">
      <h4 className="font-semibold">Shared goals</h4>
      <ul className="space-y-3 text-sm">
        {goals.map((g, i) => (
          <li key={i}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {g.name} {g.done ? <Badge tone="accent">Done</Badge> : null}
                {g.archived ? <Badge>Put away</Badge> : null}
              </span>
              <span className="tabular-nums">
                {money(g.progressMinor)} {g.kind === 'pay_down' ? 'paid down' : 'saved'} of{' '}
                {money(g.targetMinor)}
              </span>
            </div>
            {g.contributions.length > 0 ? (
              <p className="text-muted">
                {g.contributions.map((c) => `${c.name} ${money(c.amountMinor)}`).join(' · ')}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Purchases({
  purchases,
  money,
}: {
  purchases: DepartureStatement['purchases'];
  money: Money;
}) {
  return (
    <Card className="space-y-2">
      <h4 className="font-semibold">Purchases for you on others’ accounts</h4>
      <ul className="divide-y divide-border text-sm">
        {purchases.map((p, i) => (
          <li key={i} className="flex justify-between gap-3 py-1.5">
            <span>
              <DateText value={p.date} /> · {p.name}
              {p.category ? <span className="text-muted"> · {p.category}</span> : null}
            </span>
            <span className="tabular-nums">{money(p.amountMinor)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DeleteCopy({ householdId, copy }: { householdId: string; copy: HistoryCopy }) {
  const qc = useQueryClient();
  const { withRecentAuth, dialog } = useRecentAuth();
  const remove = useMutation({
    mutationFn: () =>
      withRecentAuth(() =>
        api('DELETE', `/api/v1/households/${householdId}/history-copies/${copy.id}`),
      ),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['households', householdId] });
      toast(`Deleted what you kept from ${copy.fromHouseholdName}.`);
    },
    onError: (e) => {
      if (e instanceof ReauthCancelled) return;
      const err = e as ApiError;
      toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
    },
  });
  return (
    <div>
      <DialogTrigger>
        <Button variant="secondary">Delete this copy</Button>
        <ConfirmDialog
          title={`Delete what you kept from ${copy.fromHouseholdName}?`}
          confirmLabel="Delete"
          destructive
          onConfirm={() => remove.mutateAsync()}
        >
          Its accounts, their transactions and this statement go for good. You can’t take them
          again: you’re no longer in that household.
        </ConfirmDialog>
      </DialogTrigger>
      {dialog}
    </div>
  );
}
