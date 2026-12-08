// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ConsentRequest, HouseholdMember } from '@fiscus/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiError } from '../api/client.js';
import { consentRequestsQuery, membersQuery } from '../api/queries.js';
import { Badge, Button, Card, DateText, toast } from './ui.js';

// Taking a joint account along when moving out (#265, ADR 0012 step 3, budgeting walkthrough D41):
// every other owner agrees, or it stays, as it would anyway. A request waits 14 days.

const failed = (e: unknown) => {
  const err = e as ApiError;
  toast(err.title, { tone: 'error', ...(err.detail ? { description: err.detail } : {}) });
};

/** The latest request about this account to this owner, from you. */
const latest = (requests: ConsentRequest[], accountId: string, memberId: string, you: string) =>
  requests.find(
    (r) =>
      r.kind === 'joint_account_transfer' &&
      r.accountId === accountId &&
      r.memberId === memberId &&
      r.requestedByMemberId === you,
  );

const STATUS: Record<ConsentRequest['status'], string> = {
  pending: 'Asked',
  accepted: 'Agreed',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
  expired: 'Didn’t answer',
};

/** Move out → Stays here: ask the other owners to let a joint account go with you. */
export function AskToTake({
  householdId,
  accountId,
  owners,
}: {
  householdId: string;
  accountId: string;
  /** The other owners. */
  owners: { memberId: string; displayName: string }[];
}) {
  const queryClient = useQueryClient();
  const requests = useQuery(consentRequestsQuery(householdId)).data ?? [];
  const you = (useQuery(membersQuery(householdId)).data ?? []).find((m) => m.isYou)?.id ?? '';
  const ask = useMutation({
    mutationFn: async (memberIds: string[]) => {
      for (const memberId of memberIds) {
        await api('POST', `/api/v1/households/${householdId}/consent-requests`, {
          body: { kind: 'joint_account_transfer', memberId, accountId },
        });
      }
    },
    onSuccess: async () => {
      toast('Asked. They have 14 days to answer.');
      await queryClient.invalidateQueries({ queryKey: ['households', householdId] });
    },
    onError: failed,
  });
  const answers = owners.map((o) => ({ ...o, r: latest(requests, accountId, o.memberId, you) }));
  const toAsk = answers
    .filter((a) => !a.r || ['declined', 'withdrawn', 'expired'].includes(a.r.status))
    .map((a) => a.memberId);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2">
      {answers
        .filter((a) => a.r)
        .map((a) => (
          <Badge key={a.memberId} tone={a.r!.status === 'accepted' ? 'accent' : 'neutral'}>
            {a.displayName}: {STATUS[a.r!.status]}
          </Badge>
        ))}
      {toAsk.length > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          onPress={() => ask.mutate(toAsk)}
          isPending={ask.isPending}
        >
          Ask to take it with you
        </Button>
      ) : null}
    </span>
  );
}

/** Household settings → Members: requests to take a joint account along, waiting on you. */
export function TransferRequestsCard({
  householdId,
  accountNames,
}: {
  householdId: string;
  accountNames: Map<string, string>;
}) {
  const queryClient = useQueryClient();
  const requests = useQuery(consentRequestsQuery(householdId)).data ?? [];
  const members: HouseholdMember[] = useQuery(membersQuery(householdId)).data ?? [];
  const you = members.find((m) => m.isYou)?.id;
  const answer = useMutation({
    mutationFn: ({ id, how }: { id: string; how: 'accept' | 'decline' }) =>
      api('POST', `/api/v1/households/${householdId}/consent-requests/${id}/${how}`),
    onSuccess: async (_d, { how }) => {
      toast(how === 'accept' ? 'You agreed.' : 'You declined. It stays here.');
      await queryClient.invalidateQueries({ queryKey: ['households', householdId] });
    },
    onError: failed,
  });
  const mine = requests.filter(
    (r) => r.kind === 'joint_account_transfer' && r.memberId === you && r.status === 'pending',
  );
  if (mine.length === 0) return null;
  const name = (id: string) => members.find((m) => m.id === id)?.displayName ?? 'Someone';
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Asked of you</h2>
      <ul className="divide-y divide-border text-sm">
        {mine.map((r) => {
          const account = (r.accountId && accountNames.get(r.accountId)) || 'A joint account';
          return (
            <li key={r.id} className="space-y-2 py-2">
              <p>
                <span className="font-medium">{name(r.requestedByMemberId)}</span> asks to take{' '}
                <span className="font-medium">{account}</span> with them if they move out.
              </p>
              <p className="text-muted">
                It would go to their household with its history, and you’d no longer own or see it.
                If you don’t agree, it stays here. Answer by <DateText value={r.expiresAt} />.
              </p>
              <span className="flex gap-2">
                <Button size="sm" onPress={() => answer.mutate({ id: r.id, how: 'accept' })}>
                  Agree
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => answer.mutate({ id: r.id, how: 'decline' })}
                >
                  Decline
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
