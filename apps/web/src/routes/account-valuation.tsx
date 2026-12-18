// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Account, type AccountValuation, formatMoney } from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { Button, Card, DateText, Form, TextField, toast } from '../components/ui.js';

// A home or car valued by hand (#152, investments walkthrough §5, I13, I15): how its value moves
// between the ones you set, and for a home, its address and the server's estimate, a suggestion
// you can use. Nothing is applied on its own.

type Data<T> = { data: T };
const base = (householdId: string, accountId: string) =>
  `/api/v1/households/${householdId}/accounts/${accountId}/valuation`;

export const valuationQuery = (householdId: string, accountId: string) =>
  queryOptions({
    queryKey: ['households', householdId, 'accounts', accountId, 'valuation'],
    queryFn: async () =>
      (await api<Data<AccountValuation>>('GET', base(householdId, accountId))).data,
  });

/** "+3% a year" from basis points, or null. */
export function describeTrend(bps: number | null): string {
  if (bps === null || bps === 0) return 'Stays as you set it between updates.';
  const pct = Math.abs(bps) / 100;
  return bps > 0
    ? `Grows ${pct}% a year between the values you set.`
    : `Loses ${pct}% a year between the values you set.`;
}

/** "3", "-15", "2.5" as basis points; "" is no trend. Undefined when it isn't a number. */
export function parseTrend(text: string): number | null | undefined {
  const t = text.trim().replace('%', '');
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < -50 || n > 50) return undefined;
  return Math.round(n * 100);
}

export function ValuationSection({
  householdId,
  account,
  owner,
}: {
  householdId: string;
  account: Account;
  owner: boolean;
}) {
  const queryClient = useQueryClient();
  const q = valuationQuery(householdId, account.id);
  const v = useQuery(q).data;
  const [trend, setTrend] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['households', householdId, 'accounts'] });
  const failed = (e: unknown) => toast((e as ApiError).title, { tone: 'error' });
  const save = useMutation({
    mutationFn: (body: { trendBps?: number | null; address?: string | null }) =>
      api('PUT', base(householdId, account.id), { body }),
    onSuccess: async () => {
      setTrend(null);
      setAddress(null);
      toast('Saved.');
      await refresh();
    },
    onError: failed,
  });
  const check = useMutation({
    mutationFn: () => api('POST', `${base(householdId, account.id)}/check`),
    onSuccess: async () => {
      toast('It’ll be checked within the hour.');
      await refresh();
    },
    onError: failed,
  });
  const use = useMutation({
    mutationFn: () => api('POST', `${base(householdId, account.id)}/use-estimate`),
    onSuccess: async () => {
      toast('Its value is the estimate now.');
      await refresh();
    },
    onError: failed,
  });
  if (!v) return null;
  const home = account.type === 'property';
  const trendText = trend ?? (v.trendBps === null ? '' : String(v.trendBps / 100));
  const trendBps = parseTrend(trendText);
  const addressText = address ?? v.address ?? '';
  const e = v.estimate;
  return (
    <section aria-labelledby="account-valuation" className="space-y-3">
      <h2 id="account-valuation" className="font-semibold">
        Value
      </h2>
      <Card className="space-y-4 text-sm">
        <p className="text-muted">{describeTrend(v.trendBps)}</p>
        {e ? (
          <div className="space-y-2">
            <p>
              {e.provider === 'rentcast' ? 'RentCast' : e.provider} estimates{' '}
              <span className="font-semibold tabular-nums">
                {formatMoney(e.valueMinor, account.currency)}
              </span>
              {e.lowMinor !== null && e.highMinor !== null ? (
                <span className="text-muted tabular-nums">
                  {' '}
                  ({formatMoney(e.lowMinor, account.currency)} to{' '}
                  {formatMoney(e.highMinor, account.currency)})
                </span>
              ) : null}
              <span className="text-muted">
                , <DateText value={e.at} />.
              </span>
            </p>
            {owner ? (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onPress={() => use.mutate()} isPending={use.isPending}>
                  Use this value
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => check.mutate()}
                  isPending={check.isPending}
                >
                  Check again
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {home && v.address ? (
          // Zillow's own page for the home, in the person's browser (#152): its Zestimate can't
          // be read by the server, so this is how to check it; nothing goes to Zillow from here.
          <p>
            <a
              href={zillowUrl(v.address)}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-accent underline underline-offset-2"
            >
              See it on Zillow
            </a>
            <span className="text-muted">
              {' '}
              to check its Zestimate, then set its value here if you’d like.
            </span>
          </p>
        ) : null}
        {e ? null : v.estimateStatus === 'not_found' ? (
          <p className="text-muted">
            No estimate for this address. Check it’s the full street address, city, state and ZIP.
          </p>
        ) : v.canEstimate && v.address ? (
          <p className="text-muted">Its estimate is on the way, usually within the hour.</p>
        ) : null}
        {owner ? (
          <Form
            className="space-y-3"
            onSubmit={(ev: FormEvent<HTMLFormElement>) => {
              ev.preventDefault();
              const body: { trendBps?: number | null; address?: string | null } = {};
              if (trendBps !== undefined && trendBps !== v.trendBps) body.trendBps = trendBps;
              if (home && addressText.trim() !== (v.address ?? '')) {
                body.address = addressText.trim() || null;
              }
              save.mutate(body);
            }}
          >
            <TextField
              label="Yearly change, %"
              description="Positive grows it, negative shrinks it: 3 for a home gaining 3% a year, -15 for a car. Empty keeps it as set."
              inputMode="decimal"
              value={trendText}
              onChange={setTrend}
              isInvalid={trendBps === undefined}
              errorMessage="A percentage between -50 and 50."
            />
            {home ? (
              <TextField
                label="Address"
                description={
                  v.canEstimate
                    ? 'Street, city, state and ZIP. Sent to RentCast for an estimate about once a month, and nothing else. Only owners see it.'
                    : 'Street, city, state and ZIP. Only owners see it. This server doesn’t estimate home values.'
                }
                value={addressText}
                onChange={setAddress}
                autoComplete="street-address"
              />
            ) : null}
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              isDisabled={trendBps === undefined || (trend === null && address === null)}
              isPending={save.isPending}
            >
              Save
            </Button>
          </Form>
        ) : null}
      </Card>
    </section>
  );
}

/**
 * Zillow's search for an address, as its own links write one: words joined by hyphens, ending
 * "_rb" (#152). Opened in the person's browser; the server never asks Zillow anything.
 */
export function zillowUrl(address: string): string {
  const path = address
    .trim()
    .replace(/[\s/]+/g, '-')
    .replace(/-+/g, '-');
  return `https://www.zillow.com/homes/${encodeURIComponent(path).replace(/%2C/g, ',')}_rb/`;
}
