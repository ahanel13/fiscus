// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  allocate,
  type AllocationDimension,
  ASSET_CLASS_LABELS,
  ASSET_CLASSES,
  type AssetClass,
  formatMoney,
  type Holding,
  type HouseholdMember,
  diversificationInsights,
  type InvestmentsOverview,
  shownInsights,
} from '@fiscus/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { preferencesQuery } from '../api/queries.js';
import { type FormEvent, useMemo, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  Button,
  Card,
  Dialog,
  DialogActions,
  Form,
  SegmentedControl,
  Switch,
  Select,
  SelectItem,
  TextField,
  toast,
} from '../components/ui.js';

// Allocation (#145, investments walkthrough §2, I6, I7, I9): what you own by asset class, sector,
// account or owner, as bars. A fund counts by what's in it when Fiscus knows; one it doesn't is
// Other until the household sets its class, which is everyone's (I7).

const percent = (share: number) =>
  share.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 });

export function Allocation({
  householdId,
  overview,
  members,
  you,
  canEdit,
  onClassify,
}: {
  householdId: string;
  overview: InvestmentsOverview;
  members: HouseholdMember[];
  you: string;
  /** Not a viewer: sets the target mix (#148). */
  canEdit: boolean;
  onClassify: (holding: Holding) => void;
}) {
  const [by, setBy] = useState<AllocationDimension>('class');
  const [targeting, setTargeting] = useState(false);
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.displayName])), [members]);
  // By owner only where there's a choice (I9): more than one owner among the accounts.
  const owners = new Set(overview.accounts.map((a) => a.ownerIds.join(','))).size > 1;
  const options: { value: AllocationDimension; label: string }[] = [
    { value: 'class', label: 'Asset class' },
    { value: 'sector', label: 'Sector' },
    { value: 'account', label: 'Account' },
    { value: 'tax', label: 'Tax' },
    ...(owners ? [{ value: 'owner' as const, label: 'Owner' }] : []),
  ];
  const shown = by === 'owner' && !owners ? 'class' : by;
  // Homes and land as real estate (#146): counted unless you leave them out, for you.
  const queryClient = useQueryClient();
  const prefs = useQuery(preferencesQuery(householdId)).data;
  const withHomes = prefs?.[REAL_ESTATE] !== false;
  const homes = (overview.realEstate ?? []).filter((r) => (r.balanceMinor ?? 0) > 0);
  const setHomes = useMutation({
    mutationFn: (value: boolean) =>
      api('PUT', `/api/v1/households/${householdId}/preferences/${REAL_ESTATE}`, {
        body: { value },
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['households', householdId, 'preferences'] }),
  });
  const a = allocate(overview, shown, names, you, { realEstate: withHomes });
  // The target mix, by class (#148, I7): each class's share against it, and any class aimed for
  // that holds nothing yet.
  const target = shown === 'class' ? overview.target : null;
  const slices = target
    ? [
        ...a.slices,
        ...(Object.keys(target) as AssetClass[])
          .filter((c) => !a.slices.some((x) => x.key === c))
          .map((c) => ({ key: c, label: ASSET_CLASS_LABELS[c], valueMinor: 0, share: 0 })),
      ]
    : a.slices;
  const unclassified = overview.holdings.filter((h) => h.classification.source === 'unknown');
  const guessed = overview.accounts.filter((a) => a.taxTreatmentGuessed).map((a) => a.name);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Allocation</h2>
        <SegmentedControl aria-label="Group by" options={options} value={shown} onChange={setBy} />
      </div>
      {slices.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing to break down yet.</p>
      ) : (
        <ul className="mt-4 space-y-3" aria-label={`Allocation by ${shown}`}>
          {slices.map((s) => (
            <li key={s.key}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{s.label}</span>
                <span className="shrink-0 tabular-nums">
                  <span className="font-medium">{percent(s.share)}</span>
                  <span className="ml-2 text-muted">
                    {formatMoney(s.valueMinor, overview.currency)}
                  </span>
                </span>
              </div>
              <div aria-hidden className="relative mt-1 h-2 rounded-full bg-surface-2">
                <div
                  className="h-2 rounded-full bg-accent"
                  style={{ width: `${Math.max(s.share * 100, 0.5)}%` }}
                />
                {target?.[s.key as AssetClass] !== undefined ? (
                  <div
                    className="absolute -inset-y-1 w-0.5 rounded bg-fg"
                    style={{ left: `${target[s.key as AssetClass]}%` }}
                  />
                ) : null}
              </div>
              {target ? <TargetGap share={s.share} target={target[s.key as AssetClass]} /> : null}
            </li>
          ))}
        </ul>
      )}
      {homes.length > 0 && shown !== 'tax' ? (
        <div className="mt-3">
          <Switch isSelected={withHomes} onChange={(v) => setHomes.mutate(v)}>
            Count {homes.length === 1 ? homes[0]!.name : 'homes and land'} as real estate
          </Switch>
        </div>
      ) : null}
      {shown === 'class' && canEdit ? (
        <div className="mt-3">
          <Button size="sm" variant="secondary" onPress={() => setTargeting(true)}>
            {overview.target ? 'Change the target mix' : 'Set a target mix'}
          </Button>
        </div>
      ) : null}
      {targeting ? (
        <TargetDialog
          householdId={householdId}
          target={overview.target}
          onClose={() => setTargeting(false)}
        />
      ) : null}
      <Insights householdId={householdId} overview={overview} />
      <div className="mt-3 space-y-1 text-xs text-muted">
        {shown === 'class' && unclassified.length > 0 ? (
          <p>
            Counted as Other until you set what they are:{' '}
            {unclassified.map((h, i) => (
              <span key={h.security.id}>
                {i > 0 ? ', ' : null}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-auto min-h-0 px-1 py-0 text-xs font-medium underline underline-offset-2"
                  onPress={() => onClassify(h)}
                >
                  {h.security.ticker ?? h.security.name}
                </Button>
              </span>
            ))}
          </p>
        ) : null}
        {(shown === 'class' || shown === 'sector') && a.notBrokenDown.length > 0 ? (
          <p>
            Not broken down: {a.notBrokenDown.join(', ')}. What’s in{' '}
            {a.notBrokenDown.length === 1 ? 'it' : 'them'} isn’t known here, only the balance.
          </p>
        ) : null}
        {shown === 'tax' && guessed.length > 0 ? (
          <p>
            Guessed from {guessed.length === 1 ? 'its name' : 'their names'}: {guessed.join(', ')}.
            Set how each is taxed in its settings.
          </p>
        ) : null}
        {(shown === 'class' || shown === 'sector') && a.unpriced > 0 ? (
          <p>
            {a.unpriced === 1 ? 'One holding has' : `${a.unpriced} holdings have`} no price yet and{' '}
            {a.unpriced === 1 ? 'isn’t' : 'aren’t'} counted.
          </p>
        ) : null}
      </div>
    </Card>
  );
}

/** What a holding counts as, for its row in Holdings. */
export function classLabel(h: Holding): string {
  const c = h.classification;
  if (c.source === 'unknown') return 'Not classified';
  const entries = Object.entries(c.classes) as [AssetClass, number][];
  return entries.length === 1
    ? ASSET_CLASS_LABELS[entries[0]![0]]
    : entries.map(([cls, w]) => `${ASSET_CLASS_LABELS[cls]} ${percent(w)}`).join(', ');
}

/** The household's class and sector for a security (I7): everyone who sees it sees them. */
export function Classify({
  householdId,
  holding,
  onClose,
}: {
  householdId: string;
  holding: Holding;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const own = holding.classification.source === 'household';
  const ownClass = own ? (Object.keys(holding.classification.classes)[0] as AssetClass) : null;
  const [cls, setCls] = useState<AssetClass | 'fiscus'>(ownClass ?? 'fiscus');
  const [sector, setSector] = useState(holding.classification.sector ?? '');
  const name = holding.security.ticker ?? holding.security.name;
  const save = useMutation({
    mutationFn: () =>
      api(
        'PUT',
        `/api/v1/households/${householdId}/securities/${holding.security.id}/classification`,
        {
          body: { assetClass: cls === 'fiscus' ? null : cls, sector: sector.trim() || null },
        },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'investments'] });
      onClose();
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });
  return (
    <Dialog title={`What ${name} is`} isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <Form
        className="space-y-3"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-muted">
          For allocation, for everyone in the household who sees it.
        </p>
        <Select
          label="Asset class"
          value={cls}
          onChange={(v) => v && setCls(v as AssetClass | 'fiscus')}
        >
          <SelectItem id="fiscus">
            {own || holding.classification.source === 'unknown'
              ? 'Fiscus’s'
              : `Fiscus’s: ${classLabel(holding)}`}
          </SelectItem>
          {ASSET_CLASSES.map((c) => (
            <SelectItem key={c} id={c}>
              {ASSET_CLASS_LABELS[c]}
            </SelectItem>
          ))}
        </Select>
        <TextField
          label="Sector"
          description="Technology, Health care, Diversified…"
          value={sector}
          onChange={setSector}
          maxLength={60}
        />
        <DialogActions>
          <Button type="submit" isPending={save.isPending}>
            Save
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}

/** A class's share against the target: "Target 60%, 5 points under". */
function TargetGap({ share, target }: { share: number; target: number | undefined }) {
  if (target === undefined) {
    return <p className="mt-0.5 text-xs text-muted">Not in the target mix</p>;
  }
  const gap = Math.round(share * 100 - target);
  return (
    <p className="mt-0.5 text-xs text-muted">
      Target {target}%
      {gap === 0
        ? ', on target'
        : `, ${Math.abs(gap)} point${Math.abs(gap) === 1 ? '' : 's'} ${gap > 0 ? 'over' : 'under'}`}
    </p>
  );
}

/** The household's target mix (#148, I7): whole percent per class, adding up to 100. */
function TargetDialog({
  householdId,
  target,
  onClose,
}: {
  householdId: string;
  target: InvestmentsOverview['target'];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<AssetClass, string>>(
    () =>
      Object.fromEntries(
        ASSET_CLASSES.map((c) => [c, target?.[c] !== undefined ? String(target[c]) : '']),
      ) as Record<AssetClass, string>,
  );
  const total = ASSET_CLASSES.reduce((s, c) => s + (Number(values[c]) || 0), 0);
  const valid = ASSET_CLASSES.every((c) => values[c] === '' || /^\d{1,3}$/.test(values[c]));
  const send = useMutation({
    mutationFn: (body: { target: Partial<Record<AssetClass, number>> | null }) =>
      api('PUT', `/api/v1/households/${householdId}/investments/target`, { body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['households', householdId, 'investments'] });
      onClose();
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });
  return (
    <Dialog title="Target mix" isOpen onOpenChange={(open) => (open ? null : onClose())}>
      <Form
        className="space-y-3"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          send.mutate({
            target: Object.fromEntries(
              ASSET_CLASSES.filter((c) => Number(values[c]) > 0).map((c) => [c, Number(values[c])]),
            ),
          });
        }}
      >
        <p className="text-sm text-muted">
          What you aim for, in percent of what you hold, for the household. Allocation shows how far
          each class is from it.
        </p>
        <div className="grid grid-cols-2 gap-3">
          {ASSET_CLASSES.map((c) => (
            <TextField
              key={c}
              label={ASSET_CLASS_LABELS[c]}
              value={values[c]}
              onChange={(v) => setValues((was) => ({ ...was, [c]: v.trim() }))}
              inputMode="numeric"
              maxLength={3}
            />
          ))}
        </div>
        <p
          className={total === 100 ? 'text-sm text-muted' : 'text-sm text-warning'}
          aria-live="polite"
        >
          Adds up to {total}%{total === 100 ? '' : ': it needs to be 100%'}.
        </p>
        <DialogActions>
          {target ? (
            <Button variant="secondary" onPress={() => send.mutate({ target: null })}>
              Clear it
            </Button>
          ) : null}
          <Button type="submit" isDisabled={!valid || total !== 100} isPending={send.isPending}>
            Save
          </Button>
        </DialogActions>
      </Form>
    </Dialog>
  );
}

export const DISMISSED = 'investments:insights-dismissed';
/** Your choice to count homes and land in allocation (#146). */
export const REAL_ESTATE = 'investments:real-estate';

/**
 * What stands out (#148, I8): described, never advised. Each can be dismissed, for you, and
 * stays away until it says something else.
 */
function Insights({
  householdId,
  overview,
}: {
  householdId: string;
  overview: InvestmentsOverview;
}) {
  const queryClient = useQueryClient();
  const prefs = useQuery(preferencesQuery(householdId)).data;
  const dismissed = (prefs?.[DISMISSED] as Record<string, string> | undefined) ?? {};
  const all = diversificationInsights(overview);
  const shown = shownInsights(all, dismissed);
  const dismiss = useMutation({
    mutationFn: (value: Record<string, string>) =>
      api('PUT', `/api/v1/households/${householdId}/preferences/${encodeURIComponent(DISMISSED)}`, {
        body: { value },
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['households', householdId, 'preferences'] }),
  });
  if (shown.length === 0) return null;
  return (
    <section aria-label="What stands out" className="mt-4 border-t border-border pt-3">
      <h3 className="text-sm font-medium">What stands out</h3>
      <ul className="mt-1 space-y-1">
        {shown.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 text-sm">
            <span>{i.text}</span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Dismiss: ${i.text}`}
              onPress={() =>
                // Only what's showing now is kept: a dismissal for what's gone has nothing to hide.
                dismiss.mutate({
                  ...Object.fromEntries(
                    Object.entries(dismissed).filter(([id]) => all.some((x) => x.id === id)),
                  ),
                  [i.id]: i.signature,
                })
              }
            >
              Dismiss
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
