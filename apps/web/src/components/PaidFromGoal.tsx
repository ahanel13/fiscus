// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CategoryGroup, HouseholdMember, Transaction } from '@fiscus/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiError } from '../api/client.js';
import { goalsQuery } from '../api/queries.js';
import { categoryNames } from '../lib/rules.js';
import { Amount } from './Amount.js';
import { claimLabel } from './GoalRow.js';
import { Button, Menu, MenuItem, MenuTrigger, Select, SelectItem, toast } from './ui.js';

const NONE = '__none__';

/** Whether a transaction could be paid from a goal: a purchase, whole, not a transfer (G6). */
export const spendable = (t: Transaction) =>
  t.amountMinor < 0 && !t.hasSplits && !t.transfer && !t.transferExternal;

/**
 * Paid from a goal (goals and budgets G6, G14, goals walkthrough §7, G20): a savings goal's
 * claims pay for the purchase, so in the budget it shows in its category, marked with the goal,
 * and doesn't count. Says which claims it came off, and lets you take it from another first.
 */
export function PaidFromGoal({
  householdId,
  t,
  members,
  groups,
  onChanged,
}: {
  householdId: string;
  t: Transaction;
  members: HouseholdMember[];
  groups: CategoryGroup[];
  onChanged: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const overview = useQuery({ ...goalsQuery(householdId), enabled: spendable(t) });
  const url = `/api/v1/households/${householdId}/transactions/${t.id}/goal-spend`;
  const done = async () => {
    await Promise.all([
      onChanged(),
      queryClient.invalidateQueries({ queryKey: goalsQuery(householdId).queryKey }),
      queryClient.invalidateQueries({ queryKey: ['households', householdId, 'budgets'] }),
    ]);
  };
  const onError = (e: unknown) => toast((e as ApiError).title, { tone: 'error' });
  const pay = useMutation({
    mutationFn: (body: { goalId: string; accountIds?: string[] }) => api('PUT', url, { body }),
    onSuccess: done,
    onError,
  });
  const unpay = useMutation({
    mutationFn: () => api('DELETE', url),
    onSuccess: async () => {
      await done();
      toast('No longer paid from a goal. Its claims have it back.');
    },
    onError,
  });

  if (!spendable(t) || (!t.can.categorize && !t.goalSpend)) return null;
  // Savings goals only (G14); the one it's paid from stays listed, put away or not.
  const goals = (overview.data?.goals ?? []).filter((g) => g.kind === 'save');
  const spend = t.goalSpend;
  const goal = spend ? goals.find((g) => g.id === spend.goalId) : undefined;
  const spent = -t.amountMinor;
  const category = (t.categoryId && categoryNames(groups).get(t.categoryId)) || 'Uncategorized';
  const others = goal?.claims.filter((c) => !spend?.draws.some((d) => d.accountId === c.accountId));
  const busy = pay.isPending || unpay.isPending;

  return (
    <section className="space-y-2">
      <Select
        label="Paid from a goal"
        value={spend?.goalId ?? NONE}
        onChange={(v) => {
          const id = String(v);
          if (id === (spend?.goalId ?? NONE)) return;
          if (id === NONE) unpay.mutate();
          else pay.mutate({ goalId: id });
        }}
        isDisabled={!t.can.categorize || busy}
      >
        <SelectItem id={NONE} textValue="None">
          None
        </SelectItem>
        {spend && !goal ? (
          <SelectItem id={spend.goalId} textValue={spend.goalName}>
            {spend.goalName}
          </SelectItem>
        ) : null}
        {goals.map((g) => (
          <SelectItem key={g.id} id={g.id} textValue={g.name}>
            {g.name}
            {g.scope === 'mine' && members.length > 1 ? (
              <span className="text-muted"> · yours</span>
            ) : null}
          </SelectItem>
        ))}
      </Select>
      {spend ? (
        <div className="space-y-2">
          <div role="status" className="rounded-xl bg-accent-soft p-3 text-sm">
            {spend.draws.length === 0 ? (
              <p>
                {spend.goalName} has nothing claimed to pay with, so all of it counts as ordinary
                spending.
              </p>
            ) : (
              <>
                {spend.draws.map((d) => {
                  const claim = goal?.claims.find((c) => c.accountId === d.accountId);
                  const after = claim?.valueMinor ?? 0;
                  const name = claim
                    ? claimLabel(claim, members)
                    : (d.accountName ?? 'an account you don’t see');
                  return (
                    <p key={d.accountId}>
                      {spend.goalName}’s claim on {name} went from{' '}
                      <Amount minor={after + d.amountMinor} currency={t.currency} kind="balance" />{' '}
                      to <Amount minor={after} currency={t.currency} kind="balance" />.
                    </p>
                  );
                })}
                <p className="mt-1">
                  In the budget it shows in {category}, marked from {spend.goalName}, and doesn’t
                  count against it.
                  {spend.coveredMinor < spent ? (
                    <>
                      {' '}
                      The goal covered{' '}
                      <Amount minor={spend.coveredMinor} currency={t.currency} kind="balance" />;
                      the other{' '}
                      <Amount
                        minor={spent - spend.coveredMinor}
                        currency={t.currency}
                        kind="balance"
                      />{' '}
                      counts as ordinary spending.
                    </>
                  ) : null}
                </p>
              </>
            )}
          </div>
          {spend.draws.some((d) => d.accountName) ? (
            <p className="text-xs text-muted">
              Move the money from{' '}
              {spend.draws.flatMap((d) => (d.accountName ? [d.accountName] : [])).join(' and ')}{' '}
              when you pay for it: the goal has already let go of it.
            </p>
          ) : null}
          {spend.byRule ? (
            <p className="text-xs text-muted">A rule paid it from the goal.</p>
          ) : null}
          {t.can.categorize && others && others.length > 0 ? (
            <MenuTrigger>
              <Button variant="secondary" size="sm" isPending={pay.isPending}>
                Take it from another account first
              </Button>
              <Menu
                onAction={(key) => pay.mutate({ goalId: spend.goalId, accountIds: [String(key)] })}
              >
                {others.map((c) => (
                  <MenuItem key={c.accountId} id={c.accountId}>
                    {claimLabel(c, members)}
                  </MenuItem>
                ))}
              </Menu>
            </MenuTrigger>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
