// SPDX-License-Identifier: AGPL-3.0-or-later
import type { PricesStatus } from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { ReauthCancelled, useRecentAuth } from '../components/RecentAuth.js';
import { Alert, Badge, Button, Card, DateText, Form, TextField, toast } from '../components/ui.js';

// Server → Prices (#143, investments walkthrough I16, ADR 0004): the provider the worker fetches
// daily closes from, for the tickers households hold. None by default: households set prices by
// hand. Its key is write-only.

type Data<T> = { data: T };
const pricesQuery = queryOptions({
  queryKey: ['admin', 'prices'],
  queryFn: async () => (await api<Data<PricesStatus>>('GET', '/api/v1/admin/prices')).data,
});

export function PricesSection() {
  const queryClient = useQueryClient();
  const status = useQuery(pricesQuery).data;
  const [apiKey, setApiKey] = useState('');
  const { withRecentAuth, dialog } = useRecentAuth();
  const failed = (e: unknown) => {
    if (e instanceof ReauthCancelled) return;
    toast((e as ApiError).title, { tone: 'error' });
  };
  const save = useMutation({
    mutationFn: () =>
      withRecentAuth(() =>
        api('PUT', '/api/v1/admin/prices', {
          body: { provider: 'finnhub', apiKey: apiKey.trim() },
        }),
      ),
    onSuccess: async () => {
      setApiKey('');
      toast('Saved. Prices are fetched once a day.');
      await queryClient.invalidateQueries({ queryKey: pricesQuery.queryKey });
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: () => withRecentAuth(() => api('DELETE', '/api/v1/admin/prices')),
    onSuccess: async () => {
      toast('Removed. Households set prices by hand.');
      await queryClient.invalidateQueries({ queryKey: pricesQuery.queryKey });
    },
    onError: failed,
  });
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="mr-auto font-semibold">Prices</h2>
        {status?.provider ? <Badge tone="positive">Finnhub</Badge> : <Badge>By hand</Badge>}
      </div>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          Investments are valued at each security’s latest price. Without a provider, households set
          prices by hand. With one, the server fetches a closing price once a day for every ticker
          held here; the provider sees tickers, never who holds them.
        </p>
        {status?.keyUnreadable ? (
          <Alert tone="warning">
            The saved key can’t be read on this server any more. Set it again.
          </Alert>
        ) : null}
        {status?.lastFetchedAt ? (
          <p className="text-muted">
            Last fetched <DateText value={status.lastFetchedAt} format="datetime" />.
          </p>
        ) : null}
        <Form
          className="space-y-3"
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <TextField
            label="Finnhub API key"
            description="A free key from finnhub.io covers daily US closes. It’s stored encrypted and never shown again."
            type="password"
            value={apiKey}
            onChange={setApiKey}
            autoComplete="off"
          />
          <div className="flex gap-2">
            <Button type="submit" isDisabled={apiKey.trim().length < 8} isPending={save.isPending}>
              {status?.provider ? 'Replace key' : 'Use Finnhub'}
            </Button>
            {status?.provider ? (
              <Button
                variant="secondary"
                onPress={() => remove.mutate()}
                isPending={remove.isPending}
              >
                Stop fetching prices
              </Button>
            ) : null}
          </div>
        </Form>
      </div>
      {dialog}
    </Card>
  );
}
