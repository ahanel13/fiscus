// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type AccessToken,
  type AccessTokenScope,
  type CreatedAccessToken,
  type HouseholdMember,
  MCP_PATH,
  type Membership,
} from '@fiscus/shared';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  Alert,
  Button,
  Card,
  ConfirmDialog,
  DateText,
  Dialog,
  DialogActions,
  DialogTrigger,
  Form,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  TextField,
  toast,
} from './ui.js';

// Personal access tokens (#26, TOK-01–02, assistant walkthrough §1): for Claude Code, Claude
// Desktop and other MCP clients. Each works in one household, as you. Shown once.

type Data<T> = { data: T };
const tokensKey = (householdId: string) => ['households', householdId, 'access-tokens'];
const base = (householdId: string) => `/api/v1/households/${householdId}/access-tokens`;

const SCOPE_LABEL: Record<AccessTokenScope, string> = {
  read: 'Read',
  write: 'Read and change',
};
const EXPIRIES = [
  { id: '30', label: 'In 30 days' },
  { id: '90', label: 'In 90 days' },
  { id: '365', label: 'In a year' },
  { id: 'never', label: 'Never' },
];

/** Settings → Access tokens: yours, in every household you're in. */
export function AccessTokensCard({ memberships }: { memberships: Membership[] }) {
  const lists = useQueries({
    queries: memberships.map((m) => ({
      queryKey: tokensKey(m.householdId),
      queryFn: async () => (await api<Data<AccessToken[]>>('GET', base(m.householdId))).data,
    })),
  });
  const mine = memberships.flatMap((m, i) =>
    (lists[i]?.data ?? []).filter((t) => t.mine).map((t) => ({ ...t, household: m })),
  );
  const [made, setMade] = useState<CreatedAccessToken | null>(null);
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Access tokens</h2>
          <p className="text-sm text-muted">
            For Claude Code, Claude Desktop and other MCP clients. Each works in one household, as
            you, and sees only what you see.
          </p>
        </div>
        {memberships.length > 0 ? <NewToken memberships={memberships} onMade={setMade} /> : null}
      </div>
      {mine.length === 0 ? (
        <p className="text-sm text-muted">No tokens yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {mine.map((t) => (
            <TokenRow
              key={t.id}
              token={t}
              householdId={t.household.householdId}
              detail={`${memberships.length > 1 ? `${t.household.householdName} · ` : ''}${SCOPE_LABEL[t.scope]}`}
            />
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">
        A token is shown once, when you make it. Fiscus keeps only a fingerprint of it, so a lost
        one is revoked and replaced, not recovered.
      </p>
      {made ? <TokenMade token={made} onClose={() => setMade(null)} /> : null}
    </Card>
  );
}

/** Household settings → Members, for owners: every member's tokens (TOK-02). */
export function HouseholdTokens({
  householdId,
  members,
}: {
  householdId: string;
  members: HouseholdMember[];
}) {
  const [list] = useQueries({
    queries: [
      {
        queryKey: tokensKey(householdId),
        queryFn: async () => (await api<Data<AccessToken[]>>('GET', base(householdId))).data,
      },
    ],
  });
  const tokens = list?.data ?? [];
  if (tokens.length === 0) return null;
  const name = (id: string) => members.find((m) => m.id === id)?.displayName ?? 'A member';
  return (
    <Card>
      <h2 className="mb-1 font-semibold">Access tokens in this household</h2>
      <p className="mb-3 text-sm text-muted">
        MCP clients and scripts acting as a member. You see who has one, never the token, and can
        revoke any.
      </p>
      <ul className="divide-y divide-border">
        {tokens.map((t) => (
          <TokenRow
            key={t.id}
            token={t}
            householdId={householdId}
            detail={`${t.mine ? 'Yours' : name(t.memberId)} · ${SCOPE_LABEL[t.scope]}`}
          />
        ))}
      </ul>
    </Card>
  );
}

function TokenRow({
  token: t,
  householdId,
  detail,
}: {
  token: AccessToken;
  householdId: string;
  detail: string;
}) {
  const qc = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api('DELETE', `${base(householdId)}/${t.id}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: tokensKey(householdId) });
      toast(`Revoked ${t.name}.`);
    },
  });
  return (
    <li className="flex flex-wrap items-center gap-3 py-2 text-sm">
      <KeyRound aria-hidden className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{t.name}</span>
        <span className="text-xs text-muted">
          {detail} · made <DateText value={t.createdAt} /> ·{' '}
          {t.expiresAt ? (
            <>
              expires <DateText value={t.expiresAt} />
            </>
          ) : (
            'never expires'
          )}
        </span>
      </span>
      <span className="text-xs text-muted">
        {t.lastUsedAt ? (
          <>
            Used <DateText value={t.lastUsedAt} format="datetime" />
          </>
        ) : (
          'Not used yet'
        )}
      </span>
      <DialogTrigger>
        <Button variant="secondary" size="sm">
          Revoke
        </Button>
        <ConfirmDialog
          title={`Revoke ${t.name}?`}
          confirmLabel="Revoke"
          destructive
          onConfirm={() => revoke.mutateAsync()}
        >
          It stops working at once. Whatever uses it will need a new one.
        </ConfirmDialog>
      </DialogTrigger>
    </li>
  );
}

function NewToken({
  memberships,
  onMade,
}: {
  memberships: Membership[];
  onMade: (t: CreatedAccessToken) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [householdId, setHouseholdId] = useState(memberships[0]!.householdId);
  const viewer = memberships.find((m) => m.householdId === householdId)?.role === 'viewer';
  const [scope, setScope] = useState<AccessTokenScope>('read');
  const [expiry, setExpiry] = useState('90');
  const create = useMutation({
    mutationFn: () =>
      api<Data<CreatedAccessToken>>('POST', base(householdId), {
        body: {
          name: name.trim(),
          scope: viewer ? 'read' : scope,
          expiresInDays: expiry === 'never' ? null : Number(expiry),
        },
      }),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: tokensKey(householdId) });
      setOpen(false);
      setName('');
      onMade(res.data);
    },
  });
  const err = create.error as ApiError | null;
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Button>New token</Button>
      <Dialog title="New access token">
        <Form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
          validationErrors={err?.fieldErrors()}
        >
          <p className="text-sm text-muted">
            For an MCP client or a script. It acts as you, in one household, and sees only what you
            see.
          </p>
          <TextField
            label="Name"
            value={name}
            onChange={setName}
            isRequired
            maxLength={60}
            placeholder="Claude Code on the laptop"
            autoFocus
          />
          {memberships.length > 1 ? (
            <Select
              label="Household"
              value={householdId}
              onChange={(v) => v && setHouseholdId(String(v))}
            >
              {memberships.map((m) => (
                <SelectItem key={m.householdId} id={m.householdId}>
                  {m.householdName}
                </SelectItem>
              ))}
            </Select>
          ) : null}
          <RadioGroup
            label="What it can do"
            value={viewer ? 'read' : scope}
            onChange={(v) => setScope(v as AccessTokenScope)}
          >
            <Radio value="read">
              <span>
                <span className="font-medium">Read</span>
                <span className="block text-muted">
                  Ask about your accounts, transactions, budget, goals and bills.
                </span>
              </span>
            </Radio>
            <Radio value="write" isDisabled={viewer}>
              <span>
                <span className="font-medium">Read and change</span>
                <span className="block text-muted">
                  {viewer
                    ? 'A viewer’s token can read, not change things.'
                    : 'Also recategorize, tag, change rules and more, as you could. Each change can be reverted.'}
                </span>
              </span>
            </Radio>
          </RadioGroup>
          <Select label="Expires" value={expiry} onChange={(v) => v && setExpiry(String(v))}>
            {EXPIRIES.map((e) => (
              <SelectItem key={e.id} id={e.id}>
                {e.label}
              </SelectItem>
            ))}
          </Select>
          {err?.formError ? <Alert>{err.formError}</Alert> : null}
          <DialogActions>
            <Button variant="secondary" onPress={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isPending={create.isPending} isDisabled={!name.trim()}>
              Make token
            </Button>
          </DialogActions>
        </Form>
      </Dialog>
    </DialogTrigger>
  );
}

function TokenMade({ token, onClose }: { token: CreatedAccessToken; onClose: () => void }) {
  const url = `${window.location.origin}${MCP_PATH}`;
  const claudeCode = `claude mcp add --transport http fiscus ${url} \\\n  --header "Authorization: Bearer ${token.token}"`;
  const desktop = JSON.stringify(
    {
      fiscus: {
        command: 'docker',
        args: [
          'run',
          '-i',
          '--rm',
          '-e',
          'FISCUS_URL',
          '-e',
          'FISCUS_TOKEN',
          'ghcr.io/ahanel13/fiscus-mcp',
        ],
        env: { FISCUS_URL: window.location.origin, FISCUS_TOKEN: token.token },
      },
    },
    null,
    2,
  );
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${what}.`);
    } catch {
      toast('Couldn’t copy: select it and copy it yourself.', { tone: 'error' });
    }
  };
  return (
    <Dialog
      title={`Your token for ${token.name}`}
      isOpen
      onOpenChange={(o) => !o && onClose()}
      isDismissable={false}
    >
      <div className="space-y-4">
        <Alert tone="warning">Copy it now: it won’t be shown again.</Alert>
        <div className="flex gap-2">
          <code className="min-w-0 flex-1 break-all rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-sm">
            {token.token}
          </code>
          <Button variant="secondary" onPress={() => copy(token.token, 'the token')}>
            Copy
          </Button>
        </div>
        <Snippet title="Claude Code" text={claudeCode} onCopy={() => copy(claudeCode, 'it')} />
        <Snippet
          title="Claude Desktop, or any client that runs a command"
          text={desktop}
          onCopy={() => copy(desktop, 'it')}
        />
        <p className="text-sm text-muted">
          {SCOPE_LABEL[token.scope]}. It works as you: what you can’t see, it can’t either. Revoke
          it here whenever you like.
        </p>
        <DialogActions>
          <Button onPress={onClose}>Done</Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

function Snippet({ title, text, onCopy }: { title: string; text: string; onCopy: () => void }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        <Button variant="ghost" size="sm" onPress={onCopy}>
          Copy
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-fg px-3 py-2 font-mono text-xs text-bg">
        {text}
      </pre>
    </div>
  );
}
