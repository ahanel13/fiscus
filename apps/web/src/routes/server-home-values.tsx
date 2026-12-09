// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ValuationsStatus } from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { ReauthCancelled, useRecentAuth } from '../components/RecentAuth.js';
import { Alert, Badge, Button, Card, Form, TextField, toast } from '../components/ui.js';

// Server → Home values (#152, investments walkthrough I15, ADR 0004): the provider the worker asks
// for an estimate of each home with an address, about once a month. None by default: homes are
// valued by hand. Its key is write-only.

type Data<T> = { data: T };
const valuationsQuery = queryOptions({
  queryKey: ['admin', 'valuations'],
  queryFn: async () => (await api<Data<ValuationsStatus>>('GET', '/api/v1/admin/valuations')).data,
});

export function HomeValuesSection() {
  const queryClient = useQueryClient();
  const status = useQuery(valuationsQuery).data;
  const [apiKey, setApiKey] = useState('');
  const { withRecentAuth, dialog } = useRecentAuth();
  const failed = (e: unknown) => {
    if (e instanceof ReauthCancelled) return;
    toast((e as ApiError).title, { tone: 'error' });
  };
  const save = useMutation({
    mutationFn: () =>
      withRecentAuth(() =>
        api('PUT', '/api/v1/admin/valuations', {
          body: { provider: 'rentcast', apiKey: apiKey.trim() },
        }),
      ),
    onSuccess: async () => {
      setApiKey('');
      toast('Saved. Homes with an address are estimated about once a month.');
      await queryClient.invalidateQueries({ queryKey: valuationsQuery.queryKey });
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: () => withRecentAuth(() => api('DELETE', '/api/v1/admin/valuations')),
    onSuccess: async () => {
      toast('Removed. Homes are valued by hand.');
      await queryClient.invalidateQueries({ queryKey: valuationsQuery.queryKey });
    },
    onError: failed,
  });
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="mr-auto font-semibold">Home values</h2>
        {status?.provider ? <Badge tone="positive">RentCast</Badge> : <Badge>By hand</Badge>}
      </div>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          Homes are valued by hand, and can grow by a yearly rate between updates. With a provider,
          the server asks it for an estimate of each home that has an address, about once a month,
          and shows it as a suggestion. Only the address is sent: never who lives there or anything
          else about the household.
        </p>
        {status?.keyUnreadable ? (
          <Alert tone="warning">
            The saved key can’t be read on this server any more. Set it again.
          </Alert>
        ) : null}

        <Form
          className="space-y-3"
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <TextField
            label="RentCast API key"
            description="A free key from rentcast.io covers 50 estimates a month: about one a month per home. It’s stored encrypted and never shown again."
            type="password"
            value={apiKey}
            onChange={setApiKey}
            autoComplete="off"
          />
          <div className="flex gap-2">
            <Button type="submit" isDisabled={apiKey.trim().length < 8} isPending={save.isPending}>
              {status?.provider ? 'Replace key' : 'Use RentCast'}
            </Button>
            {status?.provider ? (
              <Button
                variant="secondary"
                onPress={() => remove.mutate()}
                isPending={remove.isPending}
              >
                Stop estimating home values
              </Button>
            ) : null}
          </div>
        </Form>
      </div>
      {dialog}
    </Card>
  );
}
