// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DepartureProtection, HouseholdMember as Member } from '@fiscus/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DatePicker,
  DateText,
  DialogTrigger,
  toast,
} from './ui.js';

// Departure protection (#258, HH-15, ADR 0012 §Departures item 3, budgeting walkthrough D40): while
// a departure is contested, any adult member freezes the household's shared history before a day.
// Everyone sees it; the database does the refusing.

type Data<T> = { data: T };

export const departureProtectionQuery = (householdId: string) =>
  queryOptions({
    queryKey: ['households', householdId, 'departure-protection'],
    queryFn: async () =>
      (
        await api<Data<DepartureProtection | null>>(
          'GET',
          `/api/v1/households/${householdId}/departure-protection`,
        )
      ).data,
  });

const names = (list: { displayName: string }[]) => list.map((m) => m.displayName).join(', ');
const failed = (e: unknown) => {
  const err = e as ApiError;
  toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
};

/** Household settings → Members: what's frozen, or turning it on. */
export function DepartureProtectionCard({
  householdId,
  members,
  canStart,
  today,
}: {
  householdId: string;
  members: Member[];
  /** An adult member: not a viewer. */
  canStart: boolean;
  today: string;
}) {
  const p = useQuery(departureProtectionQuery(householdId)).data;
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ['households', householdId, 'departure-protection'],
    });
  const agree = useMutation({
    mutationFn: () =>
      api<Data<DepartureProtection | null>>(
        'POST',
        `/api/v1/households/${householdId}/departure-protection/agree-to-end`,
      ),
    onSuccess: async ({ data }) => {
      toast(data ? 'You’ve agreed to end it.' : 'Departure protection has ended.');
      await refresh();
    },
    onError: failed,
  });

  if (p === undefined) return null;
  if (p) {
    return (
      <Card>
        <h2 className="mb-2 flex items-center gap-2 font-semibold">
          <ShieldAlert aria-hidden className="size-4 text-warning" /> Departure protection is on
        </h2>
        <div className="space-y-2 text-sm text-muted">
          <p>
            Shared history before <DateText value={p.frozenBefore} /> can’t be deleted or changed:
            joint accounts, purchases on them or for someone, splits, who a purchase was for, and
            settle-up. New activity carries on as usual.
          </p>
          <p>
            {p.startedBy.displayName} turned it on for {names(p.departing)} leaving. It ends when
            they’ve left, when every adult agrees, or on <DateText value={p.endsAt} />.
          </p>
          {p.waitingFor.length > 0 ? <p>Waiting for: {names(p.waitingFor)}.</p> : null}
          {p.canAgree ? (
            <DialogTrigger>
              <Button variant="secondary">Agree to end it</Button>
              <ConfirmDialog
                title="Agree to end departure protection?"
                confirmLabel="Agree to end it"
                onConfirm={() => agree.mutateAsync()}
              >
                It ends once every adult has agreed. It’s in the household’s activity.
              </ConfirmDialog>
            </DialogTrigger>
          ) : null}
        </div>
      </Card>
    );
  }
  if (!canStart || members.length < 2) return null;
  return (
    <StartProtection householdId={householdId} members={members} today={today} onDone={refresh} />
  );
}

function StartProtection({
  householdId,
  members,
  today,
  onDone,
}: {
  householdId: string;
  members: Member[];
  today: string;
  onDone: () => Promise<void>;
}) {
  const [frozenBefore, setFrozenBefore] = useState<string | null>(today);
  const [departing, setDeparting] = useState<string[]>([]);
  const start = useMutation({
    mutationFn: () =>
      api('POST', `/api/v1/households/${householdId}/departure-protection`, {
        body: { frozenBefore, departingMemberIds: departing },
      }),
    onSuccess: async () => {
      toast('Departure protection is on.');
      await onDone();
    },
    onError: failed,
  });
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Departure protection</h2>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          If someone’s leaving and it’s contested, freeze the shared history before a day, so nobody
          can delete or rewrite it: joint accounts, shared purchases, splits, who a purchase was
          for, and settle-up. Everyone sees it. It ends when they’ve left, when every adult agrees,
          or after 90 days.
        </p>
        <DatePicker
          label="Freeze what happened before"
          value={frozenBefore}
          onChange={setFrozenBefore}
          maxValue={today}
        />
        <fieldset className="space-y-1">
          <legend className="mb-1 font-medium">Who’s leaving</legend>
          {members.map((m) => (
            <Checkbox
              key={m.id}
              isSelected={departing.includes(m.id)}
              onChange={(on) =>
                setDeparting((d) => (on ? [...d, m.id] : d.filter((x) => x !== m.id)))
              }
            >
              {m.displayName}
              {m.isYou ? ' (you)' : ''}
            </Checkbox>
          ))}
        </fieldset>
        {frozenBefore && frozenBefore > today ? (
          <Alert tone="warning">Choose today or a day before it.</Alert>
        ) : null}
        <DialogTrigger>
          <Button
            variant="secondary"
            isDisabled={!frozenBefore || frozenBefore > today || departing.length === 0}
          >
            Turn on departure protection
          </Button>
          <ConfirmDialog
            title="Turn on departure protection?"
            confirmLabel="Turn it on"
            onConfirm={() => start.mutateAsync()}
          >
            Everyone in the household sees it, and it’s in the household’s activity. Only every
            adult agreeing, the people leaving having left, or 90 days end it.
          </ConfirmDialog>
        </DialogTrigger>
      </div>
    </Card>
  );
}
