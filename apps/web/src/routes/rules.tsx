// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  Account,
  CategoryGroup,
  HouseholdMember,
  Rule,
  RuleActions,
  RuleConditions,
  RulePreview,
  RuleScope,
  Tag,
} from '@fiscus/shared';
import { descriptionChecks, MEMBER_COLORS, TRANSFER_RULE_DEFAULT_DAYS } from '@fiscus/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Plus, Wand2, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  accountsQuery,
  categoriesQuery,
  goalsQuery,
  householdQuery,
  membersQuery,
  preferencesQuery,
  tagsQuery,
} from '../api/queries.js';
import { Amount } from '../components/Amount.js';
import { CategoryName } from '../components/CategoryName.js';
import { EmptyState } from '../components/EmptyState.js';
import { NameCleanupCard } from './name-cleanup.js';
import {
  AmountInput,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DateText,
  Dialog,
  DialogActions,
  Menu,
  MenuItem,
  MenuTrigger,
  Select,
  SelectItem,
  SelectSection,
  SegmentedControl,
  Switch,
  TagPicker,
  TextField,
  toast,
} from '../components/ui.js';
import {
  categoryNames,
  describeActions,
  describeConditions,
  MUTED_KEY,
  type SuggestedRule,
} from '../lib/rules.js';

export { suggestMatchText } from '../lib/rules.js';

// Rules (docs/design/imports.md §3, #41): conditions → actions on transactions as they arrive,
// and on existing ones on request.

type Data<T> = { data: T };
const base = (id: string) => `/api/v1/households/${id}`;
const rulesQuery = (id: string) => ({
  queryKey: ['households', id, 'rules'],
  queryFn: async () => (await api<Data<Rule[]>>('GET', `${base(id)}/rules`)).data,
});

/** Household settings → Rules (moved from Transactions, F21). */
export function RulesSettings() {
  const { householdId } = useParams({ strict: false }) as { householdId: string };
  const household = useSuspenseQuery(householdQuery(householdId)).data;
  const members = useQuery(membersQuery(householdId)).data ?? [];
  const groups = useQuery(categoriesQuery(householdId)).data ?? [];
  const tags = useQuery(tagsQuery(householdId)).data ?? [];
  const accounts = useQuery(accountsQuery(householdId, 'all')).data ?? [];
  const list = useQuery(rulesQuery(householdId));
  const goals = useQuery(goalsQuery(householdId));
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['households', householdId] });
  const canEdit = household.you.role !== 'viewer';
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [applying, setApplying] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const names = {
    accounts: new Map(accounts.map((a) => [a.id, a.name])),
    categories: categoryNames(groups),
    tags: new Map(tags.map((t) => [t.id, t.name])),
    members: new Map(members.map((m) => [m.id, m.isYou ? 'me' : m.displayName])),
    goals: new Map((goals.data?.goals ?? []).map((g) => [g.id, g.name])),
  };
  const rules = list.data ?? [];
  const householdRules = rules.filter((r) => r.scope === 'household');
  const yours = rules.filter((r) => r.scope === 'mine');
  // Rules of your own (#58) are for households of two or more; on your own, every rule is yours.
  const scoped = members.length > 1 || yours.length > 0;

  const reorder = useMutation({
    mutationFn: (ids: string[]) =>
      api('PUT', `${base(householdId)}/rules/order`, { body: { ids } }),
    onSuccess: refresh,
  });
  const toggle = useMutation({
    mutationFn: (r: Rule) =>
      api('PATCH', `${base(householdId)}/rules/${r.id}`, { body: { enabled: !r.enabled } }),
    onSuccess: refresh,
  });
  const section = (list: Rule[], label: (i: number) => string) => (
    <ol className="space-y-2">
      {list.map((r, i) => (
        <li key={r.id}>
          <RuleCard
            rule={r}
            number={i + 1}
            label={label(i)}
            names={names}
            currency={household.baseCurrency}
            canEdit={canEdit}
            first={i === 0}
            last={i === list.length - 1}
            onToggle={() => toggle.mutate(r)}
            onMove={(by) => {
              const ids = list.map((x) => x.id);
              [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
              reorder.mutate(ids);
            }}
            onApply={() => setApplying(r)}
            onEdit={() => setEditing(r)}
            onDelete={() => setDeleting(r)}
          />
        </li>
      ))}
    </ol>
  );

  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start gap-3">
          <p className="min-w-0 flex-1 basis-64 text-sm text-muted">
            Rules tidy up transactions as they arrive: rename them, categorize them, tag them, and
            more. They run top to bottom, and a later rule wins when two set the same thing. They
            act only where their author could by hand.
          </p>
          {canEdit ? (
            <Button onPress={() => setEditing('new')}>
              <Wand2 aria-hidden className="size-4" /> New rule
            </Button>
          ) : null}
        </div>
        {canEdit && household.cleanMerchantNames ? (
          <NameCleanupCard householdId={householdId} />
        ) : null}
        {list.isPending ? null : rules.length === 0 && !(scoped && canEdit) ? (
          <EmptyState icon={Wand2} title="No rules yet">
            <p>Create one here, or from a transaction: open it and choose “Make a rule”.</p>
          </EmptyState>
        ) : !scoped ? (
          section(householdRules, (i) => `rule ${i + 1}`)
        ) : (
          <>
            <section aria-labelledby="household-rules" className="space-y-2">
              <h2 id="household-rules" className="text-base font-semibold">
                Household rules
              </h2>
              <p className="text-sm text-muted">Everyone here sees these. They run first.</p>
              {householdRules.length ? (
                section(householdRules, (i) => `household rule ${i + 1}`)
              ) : (
                <p className="text-sm text-muted">None yet.</p>
              )}
            </section>
            <section aria-labelledby="your-rules" className="space-y-2 pt-2">
              <h2 id="your-rules" className="text-base font-semibold">
                Your rules
              </h2>
              <p className="text-sm text-muted">
                Only you see these. They run after the household’s, on the accounts you own, joint
                ones included.
              </p>
              {yours.length ? (
                section(yours, (i) => `your rule ${i + 1}`)
              ) : (
                <p className="text-sm text-muted">
                  None yet. To make one, choose “Just me” when you create a rule.
                </p>
              )}
            </section>
          </>
        )}
      </div>

      {editing ? (
        <RuleEditor
          householdId={householdId}
          rule={editing === 'new' ? null : editing}
          groups={groups}
          tags={tags}
          members={members}
          accounts={accounts}
          currency={household.baseCurrency}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      ) : null}
      {applying ? (
        <ApplyDialog
          householdId={householdId}
          rule={applying}
          names={names}
          onClose={() => setApplying(null)}
          onApplied={refresh}
        />
      ) : null}
      <ConfirmDialog
        isOpen={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this rule?"
        confirmLabel="Delete rule"
        destructive
        onConfirm={async () => {
          await api('DELETE', `${base(householdId)}/rules/${deleting!.id}`);
          await refresh();
          toast('Rule deleted.');
        }}
      >
        Transactions it already changed stay as they are.
      </ConfirmDialog>
    </>
  );
}

/** One rule in a list, with its controls when you can change it. */
function RuleCard({
  rule: r,
  number,
  label,
  names,
  currency,
  canEdit,
  first,
  last,
  onToggle,
  onMove,
  onApply,
  onEdit,
  onDelete,
}: {
  rule: Rule;
  number: number;
  /** How its controls name it: "rule 2", "your rule 1". */
  label: string;
  names: Parameters<typeof describeConditions>[1] & Parameters<typeof describeActions>[1];
  currency: string;
  canEdit: boolean;
  first: boolean;
  last: boolean;
  onToggle: () => void;
  onMove: (by: -1 | 1) => void;
  onApply: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Card className="flex flex-wrap items-start gap-3 p-4">
      <span className="mt-0.5 w-6 text-sm text-muted tabular-nums">{number}.</span>
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {r.name ?? describeActions(r.actions, names)}
          {!r.enabled ? <Badge>Off</Badge> : null}
          {r.authorLeft ? <Badge tone="warning">Author left: edit to adopt</Badge> : null}
        </p>
        <p className="text-muted">When: {describeConditions(r.conditions, names, currency)}</p>
        {r.name ? <p className="text-muted">Then: {describeActions(r.actions, names)}</p> : null}
      </div>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-1">
          <Switch
            aria-label={`${r.enabled ? 'Turn off' : 'Turn on'} ${label}`}
            isSelected={r.enabled}
            onChange={onToggle}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Move ${label} up`}
            isDisabled={first}
            onPress={() => onMove(-1)}
          >
            <ArrowUp aria-hidden className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Move ${label} down`}
            isDisabled={last}
            onPress={() => onMove(1)}
          >
            <ArrowDown aria-hidden className="size-4" />
          </Button>
          <Button variant="secondary" size="sm" onPress={onApply}>
            Apply to existing
          </Button>
          <Button variant="ghost" size="sm" onPress={onEdit}>
            Edit
          </Button>
          <Button variant="ghost" size="sm" onPress={onDelete}>
            Delete
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

// ── Editor ─────────────────────────────────────────────────────────────────────────────────

type TextOp = 'contains' | 'equals' | 'starts_with';

interface Draft {
  name: string;
  /** Every condition (and), or any one (or). */
  match: 'all' | 'any';
  /** Description checks: the first is always shown; more are added. */
  checks: { op: TextOp; text: string }[];
  direction: 'any' | 'in' | 'out';
  /** Equals is the same min and max, with one field for both. */
  amountOp: 'between' | 'equals';
  min: number | null;
  max: number | null;
  accountId: string;
  category: string; // 'any' | 'none' | id
  rename: string;
  setCategory: string; // '' | id
  addTagIds: string[];
  forMembers: string[];
  markReviewed: boolean;
  exclude: boolean;
  transferTo: string; // '' | account id
  withinDays: number;
  recordIfMissing: boolean;
  goalId: string; // '' | goal id
}

const ANY = 'any';
const NONE = 'none';

function toDraft(r: {
  name?: string | null;
  conditions: RuleConditions;
  actions: RuleActions;
}): Draft {
  const c = r.conditions;
  const a = r.actions;
  return {
    name: r.name ?? '',
    match: c.match ?? 'all',
    checks: descriptionChecks(c).length
      ? descriptionChecks(c).map((x) => ({ op: x.op, text: x.value }))
      : [{ op: 'contains', text: '' }],
    direction: c.direction ?? 'any',
    amountOp: c.amount?.min !== undefined && c.amount.min === c.amount.max ? 'equals' : 'between',
    min: c.amount?.min ?? null,
    max: c.amount?.max ?? null,
    accountId: c.accountIds?.[0] ?? ANY,
    category: c.categoryId === undefined ? ANY : (c.categoryId ?? 'none'),
    rename: a.rename ?? '',
    setCategory: a.categoryId ?? '',
    addTagIds: a.addTagIds ?? [],
    forMembers: a.attribution?.map((x) => x.memberId) ?? [],
    markReviewed: a.markReviewed ?? false,
    exclude: a.exclude ?? false,
    transferTo: a.transferTo?.accountId ?? '',
    withinDays: a.transferTo?.withinDays ?? TRANSFER_RULE_DEFAULT_DAYS,
    recordIfMissing: a.transferTo?.recordIfMissing ?? false,
    goalId: a.goalId ?? '',
  };
}

function fromDraft(d: Draft): { conditions: RuleConditions; actions: RuleActions } {
  const conditions: RuleConditions = {};
  const checks = d.checks
    .filter((x) => x.text.trim())
    .map((x) => ({ op: x.op, value: x.text.trim() }));
  // One check is saved as before; several as a list.
  if (checks.length === 1) conditions.description = checks[0];
  if (checks.length > 1) conditions.descriptions = checks;
  if (d.direction !== 'any') conditions.direction = d.direction;
  if (d.min !== null || d.max !== null) {
    conditions.amount = {
      ...(d.min !== null ? { min: Math.abs(d.min) } : {}),
      ...(d.max !== null ? { max: Math.abs(d.max) } : {}),
    };
  }
  if (d.accountId !== ANY) conditions.accountIds = [d.accountId];
  if (d.category !== ANY) conditions.categoryId = d.category === 'none' ? null : d.category;
  if (d.match === 'any' && conditionCount(conditions) > 1) conditions.match = 'any';
  const actions: RuleActions = {};
  if (d.rename.trim()) actions.rename = d.rename.trim();
  if (d.setCategory) actions.categoryId = d.setCategory;
  if (d.addTagIds.length) actions.addTagIds = d.addTagIds;
  if (d.forMembers.length) actions.attribution = d.forMembers.map((memberId) => ({ memberId }));
  if (d.markReviewed) actions.markReviewed = true;
  if (d.exclude) actions.exclude = true;
  if (d.transferTo) {
    actions.transferTo = {
      accountId: d.transferTo,
      withinDays: d.withinDays,
      recordIfMissing: d.recordIfMissing,
    };
  }
  if (d.goalId) actions.goalId = d.goalId;
  return { conditions, actions };
}

/** How many conditions a rule has: each description check counts as one. */
const conditionCount = (c: RuleConditions) =>
  descriptionChecks(c).length +
  (['amount', 'direction', 'accountIds', 'categoryId'] as const).filter((k) => c[k] !== undefined)
    .length;

/** The conditions and actions beyond the two every rule starts with. */
type Part =
  | 'description'
  | 'direction'
  | 'amount'
  | 'account'
  | 'category'
  | 'rename'
  | 'tags'
  | 'members'
  | 'transfer'
  | 'reviewed'
  | 'exclude'
  | 'goal';

const CONDITIONS: { key: Part; label: string }[] = [
  { key: 'description', label: 'Another description check' },
  { key: 'direction', label: 'Money in or out' },
  { key: 'amount', label: 'Amount' },
  { key: 'account', label: 'Account' },
  { key: 'category', label: 'Category now' },
];
const ACTIONS: { key: Part; label: string }[] = [
  { key: 'rename', label: 'Rename' },
  { key: 'tags', label: 'Add tags' },
  { key: 'members', label: 'Who it’s for' },
  { key: 'transfer', label: 'Transfer to an account' },
  { key: 'reviewed', label: 'Mark reviewed' },
  { key: 'exclude', label: 'Exclude from reports and budgets' },
  { key: 'goal', label: 'Pay from a goal' },
];

/** What a part goes back to when it's removed, so the rule no longer uses it. */
const CLEARED: Record<Part, Partial<Draft>> = {
  description: {},
  direction: { direction: 'any' },
  amount: { amountOp: 'between', min: null, max: null },
  account: { accountId: ANY },
  category: { category: ANY },
  rename: { rename: '' },
  tags: { addTagIds: [] },
  members: { forMembers: [] },
  transfer: { transferTo: '', withinDays: TRANSFER_RULE_DEFAULT_DAYS, recordIfMissing: false },
  reviewed: { markReviewed: false },
  exclude: { exclude: false },
  goal: { goalId: '' },
};

function partsInUse(d: Draft): Set<Part> {
  const used: [Part, boolean][] = [
    ['direction', d.direction !== 'any'],
    ['amount', d.min !== null || d.max !== null],
    ['account', d.accountId !== ANY],
    ['category', d.category !== ANY],
    ['rename', d.rename !== ''],
    ['tags', d.addTagIds.length > 0],
    ['members', d.forMembers.length > 0],
    ['transfer', d.transferTo !== ''],
    ['reviewed', d.markReviewed],
    ['exclude', d.exclude],
    ['goal', d.goalId !== ''],
  ];
  return new Set(used.filter(([, on]) => on).map(([part]) => part));
}

/** A transfer needs two accounts you own: the one it's from and the one it goes to. */
const canTransfer = (accounts: Pick<Account, 'yourAccess' | 'closedAt'>[]) =>
  accounts.filter((a) => a.yourAccess === 'owner' && !a.closedAt).length >= 2;

/** An added condition or action, with a button that takes it out again. */
function RemovablePart({
  label,
  labelled = false,
  onRemove,
  children,
}: {
  label: string;
  /** Its control has a label above it: line the button up with the control, not the label. */
  labelled?: boolean;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">{children}</div>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Remove: ${label}`}
        onPress={onRemove}
        className={labelled ? 'mt-6 shrink-0' : 'shrink-0'}
      >
        <X aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

function AddPart({
  label,
  parts,
  onAdd,
}: {
  label: string;
  parts: { key: Part; label: string }[];
  onAdd: (part: Part) => void;
}) {
  if (!parts.length) return null;
  return (
    <MenuTrigger>
      <Button variant="secondary" size="sm">
        <Plus aria-hidden className="size-4" /> {label}
      </Button>
      <Menu placement="bottom start" aria-label={label}>
        {parts.map((p) => (
          <MenuItem key={p.key} onAction={() => onAdd(p.key)}>
            {p.label}
          </MenuItem>
        ))}
      </Menu>
    </MenuTrigger>
  );
}

export function RuleEditor({
  householdId,
  rule,
  initial,
  groups,
  tags,
  members,
  accounts,
  currency,
  onClose,
  onSaved,
}: {
  householdId: string;
  rule: Rule | null;
  /** A new rule's starting point (from a transaction). */
  initial?: { conditions: RuleConditions; actions: RuleActions };
  groups: CategoryGroup[];
  tags: Tag[];
  members: HouseholdMember[];
  accounts: Pick<Account, 'id' | 'name' | 'yourAccess' | 'balanceMode' | 'closedAt'>[];
  currency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const queryClient = useQueryClient();
  const [d, setD] = useState<Draft>(() =>
    toDraft(rule ?? { name: null, ...(initial ?? { conditions: {}, actions: {} }) }),
  );
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const setCheck = (i: number, patch: Partial<Draft['checks'][number]>) =>
    setD((x) => ({ ...x, checks: x.checks.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
  // Starts with a description and a category (F19); the rest is added as needed, and an existing
  // rule shows every part it uses.
  const [shown, setShown] = useState(() => partsInUse(d));
  const add = (part: Part) => {
    if (part === 'description') {
      setD((x) => ({ ...x, checks: [...x.checks, { op: 'contains', text: '' }] }));
      return;
    }
    setShown((x) => new Set(x).add(part));
    if (part === 'reviewed') set({ markReviewed: true });
    if (part === 'exclude') set({ exclude: true });
  };
  const remove = (part: Part) => {
    setShown((x) => {
      const next = new Set(x);
      next.delete(part);
      return next;
    });
    set(CLEARED[part]);
  };
  const body = fromDraft(d);
  // Whose rule it is, chosen when it's created; on your own, it's the household's (#58).
  const [scope, setScope] = useState<RuleScope>(rule?.scope ?? 'household');
  // Savings goals it may pay from (G14): a household rule, the household's; yours, yours too.
  const goalList = useQuery(goalsQuery(householdId)).data?.goals ?? [];
  const savingsGoals = goalList.filter(
    (g) =>
      g.kind === 'save' &&
      // On your own, a household rule may pay from your goals too: no one else sees it.
      (scope === 'mine' || g.scope === 'household' || members.length <= 1 || g.id === d.goalId),
  );
  const chooseScope = rule === null && members.length > 1;
  const valid =
    Object.keys(body.conditions).length > 0 &&
    Object.keys(body.actions).length > 0 &&
    (d.min === null || d.max === null || Math.abs(d.min) <= Math.abs(d.max));

  // What it would change, refreshed a moment after you stop editing. One of yours changes only
  // the accounts you own.
  const key = JSON.stringify({ scope, ...body });
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setSettled(key), 400);
    return () => clearTimeout(t);
  }, [key]);
  const previewQuery = useQuery({
    queryKey: ['households', householdId, 'rules', 'preview', settled],
    queryFn: async () =>
      (
        await api<Data<RulePreview>>('POST', `${base(householdId)}/rules/preview`, {
          body: JSON.parse(settled) as typeof body,
        })
      ).data,
    enabled: valid && settled === key,
  });
  const preview = valid && settled === key ? (previewQuery.data ?? null) : null;

  // Applying it to what it would change now, in the same step (the walkthrough's F18).
  const [applyNow, setApplyNow] = useState(true);
  const willApply = applyNow && (preview?.total ?? 0) > 0;
  const save = useMutation({
    mutationFn: async () => {
      const saved = rule
        ? await api<Data<Rule>>('PATCH', `${base(householdId)}/rules/${rule.id}`, {
            body: { name: d.name.trim() || null, ...body },
          })
        : await api<Data<Rule>>('POST', `${base(householdId)}/rules`, {
            body: { scope, ...(d.name.trim() ? { name: d.name.trim() } : {}), ...body },
          });
      if (!willApply) return null;
      return (
        await api<Data<{ changed: number }>>(
          'POST',
          `${base(householdId)}/rules/${saved.data.id}/apply`,
        )
      ).data.changed;
    },
    onSuccess: (changed) => {
      onSaved();
      toast(rule ? 'Rule saved.' : 'Rule created.', {
        description:
          changed === null
            ? 'It runs on transactions as they arrive. Use “Apply to existing” for the rest.'
            : `Applied to ${changed.toLocaleString('en-US')} existing ${changed === 1 ? 'transaction' : 'transactions'}, and it runs on new ones as they arrive.`,
      });
      onClose();
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });

  const allCategories = groups.map((g) => (
    <SelectSection key={g.id} title={g.name}>
      {g.categories
        .filter((c) => !c.archived)
        .map((c) => (
          <SelectItem key={c.id} id={c.id} textValue={c.name}>
            <CategoryName c={c} />
          </SelectItem>
        ))}
    </SelectSection>
  ));

  return (
    <Dialog
      title={rule ? 'Edit rule' : 'New rule'}
      size="lg"
      isOpen
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="space-y-5">
        <TextField
          label="Name (optional)"
          value={d.name}
          onChange={(name) => set({ name })}
          maxLength={80}
          placeholder="Groceries at Trader Joe’s"
        />
        {chooseScope ? (
          <div>
            <p id="rule-scope" className="mb-1 text-sm font-medium">
              Who this rule is for
            </p>
            <SegmentedControl
              aria-labelledby="rule-scope"
              options={[
                { value: 'household', label: 'Everyone in the household' },
                { value: 'mine', label: 'Just me' },
              ]}
              value={scope}
              onChange={setScope}
            />
            <p className="mt-1 text-xs text-muted">
              {scope === 'household'
                ? 'Everyone here sees it, and it runs on every account it reaches.'
                : 'Only you see it. It runs on the accounts you own, after the household’s rules.'}
            </p>
          </div>
        ) : null}

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">When a transaction…</legend>
          {conditionCount(fromDraft({ ...d, match: 'all' }).conditions) > 1 ? (
            <div>
              <SegmentedControl
                aria-label="Which conditions"
                options={[
                  { value: 'all', label: 'Matches all of these' },
                  { value: 'any', label: 'Matches any of these' },
                ]}
                value={d.match}
                onChange={(match) => set({ match })}
              />
              <p className="mt-1 text-xs text-muted">
                {d.match === 'all'
                  ? 'Every condition below has to hold (and).'
                  : 'One condition below is enough (or).'}
              </p>
            </div>
          ) : null}
          {d.checks.map((check, i) => {
            const fields = (
              <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                <Select
                  label="Description"
                  value={check.op}
                  onChange={(v) => setCheck(i, { op: v as TextOp })}
                >
                  <SelectItem id="contains">contains</SelectItem>
                  <SelectItem id="starts_with">starts with</SelectItem>
                  <SelectItem id="equals">is exactly</SelectItem>
                </Select>
                <TextField
                  label="Text"
                  value={check.text}
                  onChange={(text) => setCheck(i, { text })}
                  placeholder={i ? 'WM SUPERCENTER' : 'TRADER JOE'}
                  {...(i === d.checks.length - 1
                    ? { description: 'Matches the bank’s description or the name, ignoring case.' }
                    : {})}
                />
              </div>
            );
            return i === 0 ? (
              <div key={i}>{fields}</div>
            ) : (
              <RemovablePart
                key={i}
                label={`Description check ${i + 1}`}
                labelled
                onRemove={() => set({ checks: d.checks.filter((_, j) => j !== i) })}
              >
                {fields}
              </RemovablePart>
            );
          })}
          {shown.has('direction') ? (
            <RemovablePart label="Money in or out" onRemove={() => remove('direction')}>
              <SegmentedControl
                aria-label="Money in or out"
                options={[
                  { value: 'any', label: 'In or out' },
                  { value: 'out', label: 'Money out' },
                  { value: 'in', label: 'Money in' },
                ]}
                value={d.direction}
                onChange={(direction) => set({ direction })}
              />
            </RemovablePart>
          ) : null}
          {shown.has('amount') ? (
            <RemovablePart label="Amount" labelled onRemove={() => remove('amount')}>
              <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                <Select
                  label="Amount"
                  value={d.amountOp}
                  onChange={(v) =>
                    set(
                      v === 'equals'
                        ? { amountOp: 'equals', min: d.min ?? d.max, max: d.min ?? d.max }
                        : { amountOp: 'between' },
                    )
                  }
                >
                  <SelectItem id="between">is between</SelectItem>
                  <SelectItem id="equals">is equal to</SelectItem>
                </Select>
                {d.amountOp === 'equals' ? (
                  <AmountInput
                    label="Equal to"
                    currency={currency}
                    value={d.min}
                    onChange={(v) => set({ min: v, max: v })}
                    description="Either direction: $12.00 matches −$12.00 too."
                  />
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <AmountInput
                      label="At least"
                      currency={currency}
                      value={d.min}
                      onChange={(min) => set({ min })}
                    />
                    <AmountInput
                      label="At most"
                      currency={currency}
                      value={d.max}
                      onChange={(max) => set({ max })}
                    />
                  </div>
                )}
              </div>
            </RemovablePart>
          ) : null}
          {shown.has('account') ? (
            <RemovablePart label="Account" labelled onRemove={() => remove('account')}>
              <Select
                label="Account"
                value={d.accountId}
                onChange={(v) => set({ accountId: String(v) })}
              >
                {[
                  <SelectItem key={ANY} id={ANY}>
                    Any account
                  </SelectItem>,
                  ...accounts.map((a) => (
                    <SelectItem key={a.id} id={a.id}>
                      {a.name}
                    </SelectItem>
                  )),
                ]}
              </Select>
            </RemovablePart>
          ) : null}
          {shown.has('category') ? (
            <RemovablePart label="Category now" labelled onRemove={() => remove('category')}>
              <Select
                label="Category now"
                value={d.category}
                onChange={(v) => set({ category: String(v) })}
              >
                <SelectItem id={ANY}>Any category</SelectItem>
                <SelectItem id="none">Uncategorized</SelectItem>
                {allCategories}
              </Select>
            </RemovablePart>
          ) : null}
          <AddPart
            label="Add condition"
            parts={CONDITIONS.filter(
              (c) => !shown.has(c.key) && (c.key !== 'description' || d.checks.length < 20),
            )}
            onAdd={add}
          />
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">…then</legend>
          <Select
            label="Set category"
            value={d.setCategory || '__keep'}
            onChange={(v) => set({ setCategory: v === '__keep' ? '' : String(v) })}
          >
            <SelectItem id="__keep">Leave as is</SelectItem>
            {allCategories}
          </Select>
          {shown.has('rename') ? (
            <RemovablePart label="Rename" labelled onRemove={() => remove('rename')}>
              <TextField
                label="Rename to"
                value={d.rename}
                onChange={(rename) => set({ rename })}
                maxLength={200}
                placeholder="Trader Joe’s"
              />
            </RemovablePart>
          ) : null}
          {shown.has('tags') ? (
            <RemovablePart label="Add tags" labelled onRemove={() => remove('tags')}>
              <TagPicker
                label="Add tags"
                tags={tags}
                value={d.addTagIds}
                onChange={(addTagIds) => set({ addTagIds })}
                onCreate={async (name) => {
                  const r = await api<Data<Tag>>('POST', `${base(householdId)}/tags`, {
                    body: { name, color: MEMBER_COLORS[tags.length % MEMBER_COLORS.length] },
                  });
                  await queryClient.invalidateQueries({
                    queryKey: tagsQuery(householdId).queryKey,
                  });
                  return r.data;
                }}
              />
            </RemovablePart>
          ) : null}
          {shown.has('members') ? (
            <RemovablePart label="Who it’s for" labelled onRemove={() => remove('members')}>
              <fieldset>
                <legend className="mb-1 text-sm font-medium">Who it’s for</legend>
                <div className="flex flex-wrap gap-x-4">
                  {members.map((m) => (
                    <Checkbox
                      key={m.id}
                      isSelected={d.forMembers.includes(m.id)}
                      onChange={(on) =>
                        set({
                          forMembers: on
                            ? [...d.forMembers, m.id]
                            : d.forMembers.filter((x) => x !== m.id),
                        })
                      }
                    >
                      {m.isYou ? 'Me' : m.displayName}
                    </Checkbox>
                  ))}
                </div>
                <p className="text-xs text-muted">
                  Leave empty to keep the account’s owners. Only on accounts the rule’s author owns.
                </p>
              </fieldset>
            </RemovablePart>
          ) : null}
          {shown.has('transfer') ? (
            <RemovablePart label="Transfer" labelled onRemove={() => remove('transfer')}>
              <TransferAction d={d} set={set} accounts={accounts} />
            </RemovablePart>
          ) : null}
          {shown.has('reviewed') ? (
            <RemovablePart label="Mark reviewed" onRemove={() => remove('reviewed')}>
              <Switch
                isSelected={d.markReviewed}
                onChange={(markReviewed) => set({ markReviewed })}
              >
                Mark reviewed
              </Switch>
            </RemovablePart>
          ) : null}
          {shown.has('goal') ? (
            <RemovablePart label="Pay from a goal" labelled onRemove={() => remove('goal')}>
              <Select
                label="Pay from goal"
                value={d.goalId || null}
                placeholder="Choose a goal"
                onChange={(v) => set({ goalId: v ? String(v) : '' })}
              >
                {savingsGoals.map((g) => (
                  <SelectItem key={g.id} id={g.id} textValue={g.name}>
                    {g.name}
                  </SelectItem>
                ))}
              </Select>
              <p className="text-xs text-muted">
                Purchases it matches lower the goal’s claims, and count in their category without
                counting against it.
                {scope === 'household' && members.length > 1
                  ? ' A household rule pays from the household’s goals.'
                  : ''}
              </p>
            </RemovablePart>
          ) : null}
          {shown.has('exclude') ? (
            <RemovablePart label="Exclude" onRemove={() => remove('exclude')}>
              <Switch isSelected={d.exclude} onChange={(exclude) => set({ exclude })}>
                Exclude from reports and budgets
              </Switch>
            </RemovablePart>
          ) : null}
          <AddPart
            label="Add action"
            parts={ACTIONS.filter(
              (a) =>
                !shown.has(a.key) &&
                (a.key !== 'members' || members.length > 1) &&
                (a.key !== 'transfer' || canTransfer(accounts)) &&
                (a.key !== 'goal' || savingsGoals.length > 0),
            )}
            onAdd={add}
          />
        </fieldset>

        <div className="rounded-lg border border-border bg-surface-2 p-3 text-sm" role="status">
          {!valid ? (
            <span className="text-muted">Add at least one condition and one action.</span>
          ) : preview === null ? (
            <span className="text-muted">Checking your transactions…</span>
          ) : (
            <>
              <p>
                {preview.total === 0
                  ? 'Matches nothing it would change among the transactions you can see.'
                  : `Would change ${preview.total.toLocaleString('en-US')} ${
                      preview.total === 1 ? 'transaction' : 'transactions'
                    } you can see, if applied to existing ones.`}
              </p>
              {preview.total > 0 ? (
                <Checkbox isSelected={applyNow} onChange={setApplyNow} className="mt-2">
                  Apply it to {preview.total === 1 ? 'that one' : 'those'} now too
                </Checkbox>
              ) : null}
              {preview.changes.length ? (
                <ul className="mt-2 space-y-1 text-muted">
                  {preview.changes.slice(0, 5).map((c) => (
                    <li key={c.transactionId} className="flex gap-2">
                      <DateText value={c.date} />
                      <span className="min-w-0 flex-1 truncate">{c.displayName}</span>
                      <Amount minor={c.amountMinor} currency={c.currency} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </div>
        {rule?.scope === 'household' ? (
          <p className="text-xs text-muted">
            Saving makes you this rule’s author: it will act with your access to accounts.
          </p>
        ) : null}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button isDisabled={!valid} isPending={save.isPending} onPress={() => save.mutate()}>
            {rule ? 'Save rule' : 'Create rule'}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

const WITHIN_DAYS = [3, 5, 7, 10, 14, 21, 30];

/**
 * "Transfer to an account" (transfers.md §3): link to the other side there within some days,
 * wait for it meanwhile, or record it when it's a manual account that follows its transactions.
 */
function TransferAction({
  d,
  set,
  accounts,
}: {
  d: Draft;
  set: (patch: Partial<Draft>) => void;
  accounts: Pick<Account, 'id' | 'name' | 'yourAccess' | 'balanceMode' | 'closedAt'>[];
}) {
  const owned = accounts.filter(
    (a) => a.yourAccess === 'owner' && (!a.closedAt || a.id === d.transferTo),
  );
  const target = owned.find((a) => a.id === d.transferTo);
  const canRecord = target?.balanceMode === 'transactions';
  if (owned.length < 2 && !target) return null;
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 text-sm font-medium">Transfer</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Transfer to"
          value={d.transferTo || NONE}
          onChange={(v) => {
            const id = v && v !== NONE ? String(v) : '';
            const next = owned.find((a) => a.id === id);
            set({
              transferTo: id,
              recordIfMissing: d.recordIfMissing && next?.balanceMode === 'transactions',
            });
          }}
        >
          <SelectItem id={NONE}>Not a transfer</SelectItem>
          {owned.map((a) => (
            <SelectItem key={a.id} id={a.id}>
              {a.name}
            </SelectItem>
          ))}
        </Select>
        {target ? (
          <Select
            label="Look for the other side within"
            value={String(d.withinDays)}
            onChange={(v) => v && set({ withinDays: Number(v) })}
          >
            {[...new Set([...WITHIN_DAYS, d.withinDays])]
              .sort((x, y) => x - y)
              .map((n) => (
                <SelectItem key={n} id={String(n)}>
                  {n} days
                </SelectItem>
              ))}
          </Select>
        ) : null}
      </div>
      {target ? (
        <>
          <p className="text-xs text-muted">
            Links it to the same amount arriving in {target.name} up to {d.withinDays} days before
            or after. Until that arrives it waits, counted as a transfer, not spending.
          </p>
          <Checkbox
            isSelected={d.recordIfMissing}
            isDisabled={!canRecord}
            onChange={(recordIfMissing) => set({ recordIfMissing })}
          >
            If it isn’t there, record it in {target.name}
          </Checkbox>
          <p className="text-xs text-muted">
            {canRecord
              ? 'For an account your bank feed doesn’t cover: its balance follows. Only for transactions as they arrive, not when applying to existing ones.'
              : `${target.name}’s balance is entered by hand, so a transaction recorded there wouldn’t change it.`}
          </p>
        </>
      ) : null}
    </fieldset>
  );
}

// ── Apply to existing ──────────────────────────────────────────────────────────────────────

const FIELD_LABELS: Record<string, string> = {
  displayName: 'name',
  categoryId: 'category',
  tagIds: 'tags',
  attribution: 'who it’s for',
  reviewStatus: 'reviewed',
  excluded: 'excluded',
  goalId: 'paid from a goal',
};

const TRANSFER_OUTCOMES = {
  link: 'linked to its other side',
  record: 'other side recorded',
  wait: 'waits for its other side',
} as const;

function ApplyDialog({
  householdId,
  rule,
  names,
  onClose,
  onApplied,
}: {
  householdId: string;
  rule: Rule;
  names: { categories: Map<string, string> };
  onClose: () => void;
  onApplied: () => void;
}) {
  const preview = useQuery({
    queryKey: ['households', householdId, 'rules', rule.id, 'preview', rule.version],
    queryFn: async () =>
      (
        await api<Data<RulePreview>>('POST', `${base(householdId)}/rules/preview`, {
          body: { scope: rule.scope, conditions: rule.conditions, actions: rule.actions },
        })
      ).data,
  });
  const apply = useMutation({
    mutationFn: () =>
      api<Data<{ changed: number }>>('POST', `${base(householdId)}/rules/${rule.id}/apply`),
    onSuccess: (r) => {
      onApplied();
      toast(`${r.data.changed.toLocaleString('en-US')} changed.`);
      onClose();
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });
  const p = preview.data;
  const rows = useMemo(() => p?.changes.slice(0, 50) ?? [], [p]);
  return (
    <Dialog
      title="Apply to existing transactions"
      size="lg"
      isOpen
      onOpenChange={(o) => !o && onClose()}
    >
      <div className="space-y-4">
        {!p ? (
          <p className="text-sm text-muted" role="status">
            Checking your transactions…
          </p>
        ) : p.total === 0 ? (
          <p className="text-sm" role="status">
            Nothing to change: transactions this rule matches are already like this, or are outside
            its reach.
          </p>
        ) : (
          <>
            <p className="text-sm" role="status">
              {p.total.toLocaleString('en-US')} {p.total === 1 ? 'transaction' : 'transactions'}{' '}
              would change.
            </p>
            <ul className="max-h-80 divide-y divide-border overflow-auto rounded-lg border border-border text-sm">
              {rows.map((c) => (
                <li key={c.transactionId} className="flex flex-wrap items-center gap-x-3 px-3 py-2">
                  <DateText value={c.date} className="text-muted" />
                  <span className="min-w-0 flex-1 truncate">{c.displayName}</span>
                  <Amount minor={c.amountMinor} currency={c.currency} />
                  <span className="w-full text-xs text-muted">
                    {Object.keys(c.changes)
                      .map((f) =>
                        f === 'categoryId' && c.changes.categoryId
                          ? `category → ${names.categories.get(c.changes.categoryId[1]) ?? '…'}`
                          : f === 'displayName' && c.changes.displayName
                            ? `name → “${c.changes.displayName[1]}”`
                            : f === 'transfer' && c.changes.transfer
                              ? TRANSFER_OUTCOMES[c.changes.transfer[1].outcome]
                              : FIELD_LABELS[f],
                      )
                      .join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
            {p.total > rows.length ? (
              <p className="text-xs text-muted">
                And {(p.total - rows.length).toLocaleString('en-US')} more.
              </p>
            ) : null}
          </>
        )}
        <DialogActions>
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            isDisabled={!p || p.total === 0}
            isPending={apply.isPending}
            onPress={() => apply.mutate()}
          >
            Apply
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// ── Suggestions ────────────────────────────────────────────────────────────────────────────

/** Rules and the descriptions you muted, for deciding whether to suggest one. */
export function useRuleSuggestionContext(householdId: string) {
  const rules = useQuery(rulesQuery(householdId)).data ?? [];
  const prefs = useQuery(preferencesQuery(householdId)).data ?? {};
  const muted = Array.isArray(prefs[MUTED_KEY]) ? (prefs[MUTED_KEY] as string[]) : [];
  return { rules, muted };
}

/**
 * "Make this a rule?" after you rename or recategorize: create it (and apply it to the others it
 * matches), edit it first, or stop suggesting it for that description.
 */
const RULE_SUGGESTION_ID = 'rule-suggestion';

/** A toast's "Make a rule": the suggestion may be scrolled away, so bring it into view. */
export function ruleToastAction(s: SuggestedRule) {
  return {
    description: `Make it a rule for “${s.matchText}”?`,
    action: {
      label: 'Make a rule',
      onAction: () => {
        const el = document.getElementById(RULE_SUGGESTION_ID);
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
      },
    },
  };
}

export function RuleSuggestion({
  householdId,
  suggestion,
  groups,
  members,
  onDone,
}: {
  householdId: string;
  suggestion: SuggestedRule;
  groups: CategoryGroup[];
  members: HouseholdMember[];
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const household = useQuery(householdQuery(householdId)).data;
  const tags = useQuery(tagsQuery(householdId)).data ?? [];
  const accounts = useQuery(accountsQuery(householdId, 'all')).data ?? [];
  const { muted } = useRuleSuggestionContext(householdId);
  const [applyToOthers, setApplyToOthers] = useState(true);
  const [editing, setEditing] = useState(false);
  const body = { conditions: suggestion.conditions, actions: suggestion.actions };
  const preview = useQuery({
    queryKey: ['households', householdId, 'rules', 'preview', JSON.stringify(body)],
    queryFn: async () =>
      (await api<Data<RulePreview>>('POST', `${base(householdId)}/rules/preview`, { body })).data,
  });
  const others = preview.data?.total ?? 0;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['households', householdId] });
  const create = useMutation({
    mutationFn: async () => {
      const r = await api<Data<Rule>>('POST', `${base(householdId)}/rules`, { body });
      if (!applyToOthers || others === 0) return 0;
      return (
        await api<Data<{ changed: number }>>(
          'POST',
          `${base(householdId)}/rules/${r.data.id}/apply`,
        )
      ).data.changed;
    },
    onSuccess: async (changed) => {
      await refresh();
      toast('Rule created.', {
        ...(changed
          ? { description: `${changed.toLocaleString('en-US')} other transactions changed too.` }
          : {}),
      });
      onDone();
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });
  const mute = useMutation({
    mutationFn: () =>
      api('PUT', `${base(householdId)}/preferences/${MUTED_KEY}`, {
        body: { value: [...muted, suggestion.matchText].slice(-50) },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: preferencesQuery(householdId).queryKey });
      onDone();
    },
  });
  const names = {
    categories: categoryNames(groups),
    tags: new Map(tags.map((t) => [t.id, t.name])),
    members: new Map(members.map((m) => [m.id, m.displayName])),
  };

  return (
    <div
      id={RULE_SUGGESTION_ID}
      role="region"
      aria-label="Rule suggestion"
      className="scroll-mt-24 space-y-3 rounded-lg border border-accent/40 bg-accent-soft p-3 text-sm"
    >
      <p className="flex items-start gap-2">
        <Wand2 aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-text" />
        <span>
          <span className="font-medium">Make this a rule?</span> When the description contains “
          {suggestion.matchText}”: {describeActions(suggestion.actions, names)}.
        </span>
      </p>
      {others > 0 ? (
        <Checkbox isSelected={applyToOthers} onChange={setApplyToOthers}>
          Also change the {others.toLocaleString('en-US')} other{' '}
          {others === 1 ? 'transaction' : 'transactions'} it matches
        </Checkbox>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" isPending={create.isPending} onPress={() => create.mutate()}>
          Create rule
        </Button>
        <Button size="sm" variant="secondary" onPress={() => setEditing(true)}>
          Edit first
        </Button>
        <Button size="sm" variant="ghost" onPress={onDone}>
          Not now
        </Button>
        <Button size="sm" variant="ghost" isPending={mute.isPending} onPress={() => mute.mutate()}>
          Don’t suggest for “{suggestion.matchText}”
        </Button>
      </div>
      {editing ? (
        <RuleEditor
          householdId={householdId}
          rule={null}
          initial={body}
          groups={groups}
          tags={tags}
          members={members}
          accounts={accounts}
          currency={household?.baseCurrency ?? 'USD'}
          onClose={() => setEditing(false)}
          onSaved={() => {
            void refresh();
            onDone();
          }}
        />
      ) : null}
    </div>
  );
}
