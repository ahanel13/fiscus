// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type BrokerageStatement,
  decodeOfx,
  type HoldingChange,
  type ImportStatement,
  looksLikeOfx,
  parseBrokerageCsv,
  parseOfxInvestments,
  type StatementAccount,
  type StatementImport,
} from '@fiscus/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ApiError } from '../api/client.js';
import {
  Button,
  DateText,
  FileDrop,
  Select,
  SelectItem,
  toast,
  useToday,
} from '../components/ui.js';

// Update holdings from a brokerage's files (#142): an OFX or QFX download, Fidelity's Positions
// and Activity CSVs (both at once, as Fidelity splits them), or Vanguard's CSV. Read in the
// browser; what's sent is one account of the statement. A dry run shows what the import would
// do before anything changes.

const ACCEPT = [
  '.ofx',
  '.qfx',
  '.csv',
  'text/csv',
  'application/x-ofx',
  'application/vnd.intu.qfx',
];

/** Reads each file, and joins accounts the files share (Fidelity's positions and activity). */
export async function readFiles(files: File[], today: string): Promise<BrokerageStatement> {
  const merged = new Map<string, StatementAccount>();
  const problems: BrokerageStatement['problems'] = [];
  let format: BrokerageStatement['format'] = 'ofx';
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const head = new TextDecoder().decode(bytes.slice(0, 4096));
    const s =
      /\.(ofx|qfx)$/i.test(file.name) || looksLikeOfx(head)
        ? parseOfxInvestments(decodeOfx(bytes))
        : parseBrokerageCsv(new TextDecoder().decode(bytes), { today });
    format = s.format;
    problems.push(...s.problems);
    for (const a of s.accounts) {
      const had = merged.get(a.key);
      merged.set(
        a.key,
        had
          ? {
              ...had,
              name: had.name ?? a.name,
              positions: had.positions ?? a.positions,
              cashMinor: had.cashMinor ?? a.cashMinor,
              asOf: had.asOf ?? a.asOf,
              activity: [...had.activity, ...a.activity],
            }
          : a,
      );
    }
  }
  return { format, accounts: [...merged.values()], problems };
}

const label = (a: StatementAccount) => `${a.name ?? 'Account'}${a.mask ? ` ending ${a.mask}` : ''}`;

/** What's sent: the account's statement, its own ids and names left behind. */
export function bodyOf(a: StatementAccount): ImportStatement {
  return {
    asOf: a.asOf,
    // A short position isn't something an account entered by hand holds.
    positions: a.positions?.filter((p) => p.quantity >= 0) ?? null,
    cashMinor: a.cashMinor === null ? null : Math.max(0, a.cashMinor),
    activity: a.activity.map((x) => ({
      ...x,
      security: x.security
        ? { ...x.security, type: x.security.type === 'cash' ? 'other' : x.security.type }
        : null,
    })),
  } as ImportStatement;
}

export function ImportStatementForm({
  householdId,
  accountId,
  onDone,
  onCancel,
}: {
  householdId: string;
  accountId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const today = useToday();
  const queryClient = useQueryClient();
  const [statement, setStatement] = useState<BrokerageStatement | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<StatementImport | null>(null);
  const chosen = statement?.accounts.find((a) => a.key === key) ?? null;
  const url = `/api/v1/households/${householdId}/accounts/${accountId}/statement`;

  const send = useMutation({
    // The account is passed in: choosing one and previewing it happen in the same event.
    mutationFn: async ({ account, dryRun }: { account: StatementAccount; dryRun: boolean }) =>
      (
        await api<{ data: StatementImport }>('POST', `${url}${dryRun ? '?dryRun=true' : ''}`, {
          body: bodyOf(account),
        })
      ).data,
    onSuccess: async (r) => {
      if (r.dryRun) {
        setPreview(r);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['households', householdId] });
      toast(
        r.added > 0 ? `Imported ${r.added} transactions` : 'Holdings updated from the statement',
      );
      onDone();
    },
    onError: (e) => toast((e as ApiError).title, { tone: 'error' }),
  });

  const choose = (s: BrokerageStatement, k: string | null) => {
    setStatement(s);
    setKey(k);
    setPreview(null);
    const account = s.accounts.find((a) => a.key === k);
    if (account) send.mutate({ account, dryRun: true });
  };

  if (!statement) {
    return (
      <div className="space-y-3">
        <FileDrop
          label="Drop your brokerage’s files here"
          description="An OFX or QFX download (“for Quicken”), Fidelity’s Positions and Activity CSVs, or Vanguard’s CSV. Read here, in your browser."
          accept={ACCEPT}
          allowsMultiple
          onFiles={async (files) => {
            setError(null);
            try {
              const s = await readFiles(files, today);
              if (s.accounts.length === 0) throw new Error('There’s no account in this file');
              choose(s, s.accounts.length === 1 ? s.accounts[0]!.key : null);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button variant="secondary" onPress={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {statement.accounts.length > 1 ? (
        <Select
          label="Which account in the file"
          placeholder="Choose one"
          value={key}
          onChange={(v) => choose(statement, String(v))}
        >
          {statement.accounts.map((a) => (
            <SelectItem key={a.key} id={a.key}>
              {label(a)}
            </SelectItem>
          ))}
        </Select>
      ) : null}
      {chosen && preview ? <Preview account={chosen} preview={preview} /> : null}
      {chosen && !preview && send.isPending ? (
        <p className="text-sm text-muted">Checking what it would change…</p>
      ) : null}
      {statement.problems.length > 0 ? (
        <p className="text-xs text-muted">
          {statement.problems.length === 1
            ? '1 row was passed over'
            : `${statement.problems.length} rows were passed over`}
          : {[...new Set(statement.problems.map((p) => p.message))].join('; ')}.
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          onPress={() => {
            setStatement(null);
            setPreview(null);
          }}
        >
          Another file
        </Button>
        <Button
          isDisabled={!preview}
          isPending={send.isPending && preview !== null}
          onPress={() => chosen && send.mutate({ account: chosen, dryRun: false })}
        >
          Import
        </Button>
      </div>
    </div>
  );
}

function Changes({ title, changes }: { title: string; changes: HoldingChange[] }) {
  if (changes.length === 0) return null;
  return (
    <div>
      <p className="text-sm font-medium">{title}</p>
      <ul className="mt-1 space-y-0.5 text-sm text-muted">
        {changes.map((c) => (
          <li key={c.securityId}>
            {c.ticker ?? c.name}: {Number(c.from).toLocaleString()} →{' '}
            {Number(c.to).toLocaleString()}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the import would do, from its dry run. */
function Preview({ account, preview }: { account: StatementAccount; preview: StatementImport }) {
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <p className="text-sm">
        {preview.from ? (
          <>
            {preview.added === 0
              ? 'No new activity'
              : `${preview.added} transaction${preview.added === 1 ? '' : 's'}`}{' '}
            from <DateText value={preview.from} format="date" /> to{' '}
            <DateText value={preview.to!} format="date" />
            {preview.skipped > 0 ? `, ${preview.skipped} already in` : ''}.
          </>
        ) : (
          'No activity in the file: only what it holds.'
        )}
        {account.asOf ? (
          <>
            {' '}
            Holdings as of <DateText value={account.asOf} format="date" />.
          </>
        ) : (
          ' No holdings in the file: what’s held isn’t checked.'
        )}
      </p>
      {preview.replaced > 0 ? (
        <p className="text-sm text-muted">
          Replaces {preview.replaced} “Holdings updated”{' '}
          {preview.replaced === 1 ? 'entry' : 'entries'} in those days: the activity says what
          happened.
        </p>
      ) : null}
      <Changes title="Held the day before the activity" changes={preview.opening} />
      <Changes
        title={
          preview.from ? 'Matched to the holdings, beyond what the activity explains' : 'Holdings'
        }
        changes={preview.closing}
      />
      {preview.problems.length ? (
        <ul className="space-y-0.5 text-sm text-warning">
          {preview.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
