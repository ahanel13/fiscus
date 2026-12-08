// SPDX-License-Identifier: AGPL-3.0-or-later
import type { AdminHousehold, InstanceSettings, UpdateInstanceSettings } from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import { ReauthCancelled, useRecentAuth } from '../components/RecentAuth.js';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  DialogActions,
  Form,
  Switch,
  TextField,
  toast,
} from '../components/ui.js';

// Server → Households (ADM-03) and admin ownership recovery (#268, ADR 0012 §Departures item 7,
// ADM-04): who's in each household, never what's in it; and, with the setting on, making a
// member an owner, with a reason everyone in the household sees.

type Data<T> = { data: T };

export const adminHouseholdsQuery = queryOptions({
  queryKey: ['admin', 'households'],
  queryFn: async () => (await api<Data<AdminHousehold[]>>('GET', '/api/v1/admin/households')).data,
});
const adminSettingsQuery = queryOptions({
  queryKey: ['admin', 'settings'],
  queryFn: async () => (await api<Data<InstanceSettings>>('GET', '/api/v1/admin/settings')).data,
});

const failed = (e: unknown) => {
  if (e instanceof ReauthCancelled) return;
  const err = e as ApiError;
  toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
};

export function HouseholdsSection() {
  const queryClient = useQueryClient();
  const households = useQuery(adminHouseholdsQuery).data ?? [];
  const settings = useQuery(adminSettingsQuery).data;
  const { withRecentAuth, dialog } = useRecentAuth();
  const [granting, setGranting] = useState<{
    household: AdminHousehold;
    member: AdminHousehold['members'][number];
  } | null>(null);
  const save = useMutation({
    mutationFn: (changes: UpdateInstanceSettings) =>
      withRecentAuth(() => api('PATCH', '/api/v1/admin/settings', { body: changes })),
    onSuccess: async () => {
      toast('Saved.');
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: failed,
  });
  const recovery = settings?.['admin.ownershipRecovery'] ?? false;
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Households</h2>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          Who’s in each household on this server. You never see what’s in them.
        </p>
        <Switch
          isSelected={recovery}
          onChange={(v) => save.mutate({ 'admin.ownershipRecovery': v })}
        >
          Admin ownership recovery
        </Switch>
        <p className="text-muted">
          Lets you make a member an owner when a household has none who can be reached, after you’ve
          checked who they are outside Fiscus. You give a reason, and everyone in the household is
          told. Off by default: it puts you in the middle of their disagreements.
        </p>
        <ul className="divide-y divide-border">
          {households.map((h) => (
            <li key={h.id} className="py-2">
              <p className="font-medium">
                {h.name} {h.status !== 'active' ? <Badge>{h.status}</Badge> : null}
              </p>
              <ul className="mt-1 space-y-1">
                {h.members.map((m) => (
                  <li key={m.memberId} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {m.displayName}
                      {m.email ? <span className="text-muted"> · {m.email}</span> : null}
                    </span>
                    <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{m.role}</Badge>
                    {h.pendingGrant?.memberId === m.memberId ? (
                      <Badge tone="warning">Becoming an owner</Badge>
                    ) : recovery && m.role !== 'owner' && m.email && !h.pendingGrant ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => setGranting({ household: h, member: m })}
                      >
                        Make an owner
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
      {granting ? (
        <GrantDialog
          household={granting.household}
          member={granting.member}
          onClose={() => setGranting(null)}
          withRecentAuth={withRecentAuth}
        />
      ) : null}
      {dialog}
    </Card>
  );
}

function GrantDialog({
  household,
  member,
  onClose,
  withRecentAuth,
}: {
  household: AdminHousehold;
  member: AdminHousehold['members'][number];
  onClose: () => void;
  withRecentAuth: <T>(fn: () => Promise<T>) => Promise<T>;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const grant = useMutation({
    mutationFn: () =>
      withRecentAuth(() =>
        api('POST', `/api/v1/admin/households/${household.id}/ownership-grants`, {
          body: { memberId: member.memberId, reason: reason.trim() },
        }),
      ),
    onSuccess: async () => {
      toast(`${member.displayName} becomes an owner in a minute or so. Everyone is told.`);
      await queryClient.invalidateQueries({ queryKey: adminHouseholdsQuery.queryKey });
      onClose();
    },
    onError: failed,
  });
  return (
    <Dialog
      title={`Make ${member.displayName} an owner of ${household.name}?`}
      isOpen
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <Form
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          grant.mutate();
        }}
        className="space-y-3"
      >
        <Alert tone="warning">
          Only do this after checking who they are outside Fiscus. Nobody is demoted. Everyone in
          the household sees your reason.
        </Alert>
        <TextField
          label="Reason"
          multiline
          value={reason}
          onChange={setReason}
          isRequired
          minLength={10}
          maxLength={500}
        />
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={reason.trim().length < 10} isPending={grant.isPending}>
            Make an owner
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}
