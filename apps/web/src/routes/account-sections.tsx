// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Account, formatMoney, type InvestmentTransaction } from '@fiscus/shared';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client.js';
import {
  Button,
  Card,
  Cell,
  Column,
  DateText,
  Row,
  Skeleton,
  Table,
  TableBody,
  TableHeader,
} from '../components/ui.js';
import { investmentsQuery, TYPE_LABELS } from './investments.js';

// What's under an account valued by hand, besides its chart (#142): what an investment account
// holds and its activity, each a page at a time. The chart already shows its balances over time,
// so their table is one tab among these, not the main thing.

export const PAGE = 20;

/** The first `PAGE` rows, and "Show more" for the next. */
export function usePaged<T>(rows: readonly T[]) {
  const [shown, setShown] = useState(PAGE);
  const more =
    rows.length > shown ? (
      <div className="flex items-center justify-between gap-3 pt-3 text-sm text-muted">
        <span>
          {shown} of {rows.length}
        </span>
        <Button variant="secondary" size="sm" onPress={() => setShown((n) => n + PAGE)}>
          Show more
        </Button>
      </div>
    ) : null;
  return { rows: rows.slice(0, shown), more };
}

export const investmentActivityQuery = (householdId: string, accountId: string) =>
  queryOptions({
    queryKey: ['households', householdId, 'accounts', accountId, 'investment-transactions'],
    queryFn: async () =>
      (
        await api<{ data: InvestmentTransaction[] }>(
          'GET',
          `/api/v1/households/${householdId}/accounts/${accountId}/investment-transactions`,
        )
      ).data,
  });

const qty = (q: string) => Number(q).toLocaleString(undefined, { maximumFractionDigits: 6 });
const money = (minor: number | null, currency: string) =>
  minor === null ? '—' : formatMoney(minor, currency);

/** What this account holds, from the Investments overview. */
export function useAccountHoldings(householdId: string, account: Account, enabled: boolean) {
  const data = useQuery({ ...investmentsQuery(householdId), enabled }).data;
  return data?.holdings.flatMap((h) =>
    h.positions
      .filter((p) => p.accountId === account.id && Number(p.quantity) !== 0)
      .map((p) => ({ holding: h, position: p })),
  );
}

export function AccountHoldingsTable({
  account,
  rows,
}: {
  account: Account;
  rows: ReturnType<typeof useAccountHoldings>;
}) {
  const page = usePaged(rows ?? []);
  if (!rows) return <Skeleton className="h-40" />;
  if (rows.length === 0) return <p className="text-sm text-muted">Nothing held yet.</p>;
  return (
    <Card>
      <div className="-mx-5 overflow-x-auto">
        <Table aria-label={`What ${account.name} holds`}>
          <TableHeader>
            <Column id="security" isRowHeader>
              Security
            </Column>
            <Column id="quantity" align="end">
              Quantity
            </Column>
            <Column id="value" align="end">
              Value
            </Column>
            <Column id="basis" align="end">
              Cost basis
            </Column>
          </TableHeader>
          <TableBody items={page.rows.map((r) => ({ id: r.holding.security.id, ...r }))}>
            {({ holding: h, position: p }) => (
              <Row id={h.security.id}>
                <Cell>
                  <span className="font-medium">{h.security.ticker ?? h.security.name}</span>
                  {h.security.ticker ? (
                    <span className="block text-xs text-muted">{h.security.name}</span>
                  ) : null}
                </Cell>
                <Cell align="end">
                  <span className="tabular-nums">{qty(p.quantity)}</span>
                </Cell>
                <Cell align="end">
                  <span className="tabular-nums">{money(p.valueMinor, h.security.currency)}</span>
                </Cell>
                <Cell align="end">
                  <span className="tabular-nums">
                    {money(p.costBasisMinor, h.security.currency)}
                  </span>
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
      {page.more}
    </Card>
  );
}

export function AccountActivity({
  account,
  rows,
}: {
  account: Account;
  rows: InvestmentTransaction[] | undefined;
}) {
  const page = usePaged(rows ?? []);
  if (!rows) return <Skeleton className="h-40" />;
  if (rows.length === 0) return <p className="text-sm text-muted">No activity yet.</p>;
  return (
    <Card>
      <div className="-mx-5 overflow-x-auto">
        <Table aria-label={`${account.name} activity`}>
          <TableHeader>
            <Column id="date" isRowHeader>
              Date
            </Column>
            <Column id="what">What</Column>
            <Column id="security">Security</Column>
            <Column id="quantity" align="end">
              Quantity
            </Column>
            <Column id="amount" align="end">
              Amount
            </Column>
          </TableHeader>
          <TableBody items={page.rows}>
            {(t) => (
              <Row id={t.id}>
                <Cell>
                  <DateText value={t.date} />
                </Cell>
                <Cell>
                  {TYPE_LABELS[t.type]}
                  {t.description ? (
                    <span className="block text-xs text-muted">{t.description}</span>
                  ) : null}
                </Cell>
                <Cell>{t.security ? (t.security.ticker ?? t.security.name) : '—'}</Cell>
                <Cell align="end">
                  <span className="tabular-nums">{t.quantity === null ? '' : qty(t.quantity)}</span>
                </Cell>
                <Cell align="end">
                  <span className="tabular-nums">
                    {t.amountMinor === 0 ? '' : formatMoney(t.amountMinor, account.currency)}
                  </span>
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
      {page.more}
    </Card>
  );
}
