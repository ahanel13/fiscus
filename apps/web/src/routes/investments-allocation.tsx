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
  type InvestmentsOverview,
} from '@fiscus/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  Button,
  Card,
  Dialog,
  DialogActions,
  Form,
  SegmentedControl,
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
  overview,
  members,
  you,
  onClassify,
}: {
  overview: InvestmentsOverview;
  members: HouseholdMember[];
  you: string;
  onClassify: (holding: Holding) => void;
}) {
  const [by, setBy] = useState<AllocationDimension>('class');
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
  const a = allocate(overview, shown, names, you);
  const unclassified = overview.holdings.filter((h) => h.classification.source === 'unknown');
  const guessed = overview.accounts.filter((a) => a.taxTreatmentGuessed).map((a) => a.name);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Allocation</h2>
        <SegmentedControl aria-label="Group by" options={options} value={shown} onChange={setBy} />
      </div>
      {a.slices.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing to break down yet.</p>
      ) : (
        <ul className="mt-4 space-y-3" aria-label={`Allocation by ${shown}`}>
          {a.slices.map((s) => (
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
              <div aria-hidden className="mt-1 h-2 rounded-full bg-surface-2">
                <div
                  className="h-2 rounded-full bg-accent"
                  style={{ width: `${Math.max(s.share * 100, 0.5)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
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
