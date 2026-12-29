// SPDX-License-Identifier: AGPL-3.0-or-later
import type { TransactionsExport } from '@fiscus/shared';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { DialogTrigger } from 'react-aria-components';
import { api, ApiError } from '../api/client.js';
import { type TransactionFilters, transactionParams } from '../api/queries.js';
import { download, fileName, type Sheet, toCsv, toXlsx, transactionsSheet } from '../lib/export.js';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  RadioCard,
  RadioGroup,
  useToday,
} from './ui.js';

type Format = 'xlsx' | 'csv' | 'csv-transactions' | 'print';

/**
 * Export what's on screen (#162, reports walkthrough R12): the same range, lens and filters, as a
 * spreadsheet, CSV, or the page laid out for paper. Made in the browser; nothing is kept.
 */
export function ExportButton({
  householdId,
  what,
  about,
  sheet,
  filters,
  isDisabled,
}: {
  householdId: string;
  /** What it is: names the file and the dialog's first line. */
  what: string;
  /** Whose view, when, and narrowed to what: read before exporting, and written in the file. */
  about: string[];
  /** The report's table; none for the Transactions list, which is its transactions. */
  sheet?: () => Sheet;
  /** The transactions behind it; none for net worth. */
  filters?: TransactionFilters;
  isDisabled?: boolean;
}) {
  const today = useToday();
  const [format, setFormat] = useState<Format>('xlsx');
  const [privateNotes, setPrivateNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withTransactions = filters !== undefined && format !== 'print' && format !== 'csv';
  const lines = [what, ...about];

  const transactions = async () => {
    const params = transactionParams(filters!);
    if (privateNotes) params.set('privateNotes', 'true');
    const { rows } = (
      await api<{ data: TransactionsExport }>(
        'GET',
        `/api/v1/households/${householdId}/transactions/export?${params}`,
      )
    ).data;
    return transactionsSheet(rows, lines, privateNotes);
  };
  const run = async (close: () => void) => {
    setError(null);
    if (format === 'print') {
      close();
      // Once the dialog and its shade are gone, so they aren't on the paper.
      setTimeout(() => window.print(), 350);
      return;
    }
    setBusy(true);
    try {
      if (format === 'xlsx') {
        const sheets = [...(sheet ? [sheet()] : []), ...(filters ? [await transactions()] : [])];
        download(fileName(what, today, 'xlsx'), await toXlsx(sheets));
      } else {
        const s = format === 'csv' && sheet ? sheet() : await transactions();
        const name = format === 'csv' || !sheet ? what : `${what} transactions`;
        download(
          fileName(name, today, 'csv'),
          new Blob([toCsv(s)], { type: 'text/csv;charset=utf-8' }),
        );
      }
      close();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? [err.message, err.detail].filter(Boolean).join('. ')
          : 'Couldn’t make the file. Try again in a moment.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogTrigger onOpenChange={() => setError(null)}>
      <Button variant="secondary" isDisabled={isDisabled} className="px-2.5 sm:px-3.5">
        <Download aria-hidden className="size-4" />
        <span className="sr-only sm:not-sr-only">Export</span>
      </Button>
      <Dialog title={sheet ? 'Export this report' : 'Export transactions'} size="sm">
        {(close) => (
          <div className="space-y-4">
            <p className="text-sm text-muted">{lines.join(' · ')}</p>
            <RadioGroup aria-label="Format" value={format} onChange={(v) => setFormat(v as Format)}>
              <RadioCard
                value="xlsx"
                title="Spreadsheet (XLSX)"
                description={
                  sheet && filters
                    ? 'The report, and its transactions on a second sheet'
                    : sheet
                      ? 'The report, with every period'
                      : 'Every transaction the list has, not only those on screen'
                }
              />
              {sheet ? (
                <RadioCard value="csv" title="CSV" description="The report’s table" />
              ) : null}
              {filters ? (
                <RadioCard
                  value="csv-transactions"
                  title={sheet ? 'CSV of the transactions' : 'CSV'}
                  description={sheet ? 'The ones behind the report' : 'For other programs to read'}
                />
              ) : null}
              {sheet ? (
                <RadioCard
                  value="print"
                  title="Print or save as PDF"
                  description="Opens your browser’s print window, laid out for paper"
                />
              ) : null}
            </RadioGroup>
            {withTransactions ? (
              <Checkbox isSelected={privateNotes} onChange={setPrivateNotes}>
                Include your private notes
              </Checkbox>
            ) : null}
            {format === 'print' ? null : (
              <p className="text-xs text-muted">
                The file has only what you can see, and isn’t protected once it’s downloaded.
              </p>
            )}
            {error ? <Alert>{error}</Alert> : null}
            <DialogActions>
              <Button variant="secondary" onPress={close}>
                Cancel
              </Button>
              <Button isPending={busy} onPress={() => void run(close)}>
                {format === 'print' ? 'Print' : 'Download'}
              </Button>
            </DialogActions>
          </div>
        )}
      </Dialog>
    </DialogTrigger>
  );
}

/** What a printed report is, where the page's controls say it on screen. */
export function PrintHeading({ what, about }: { what: string; about: string[] }) {
  return (
    <div className="hidden print:block">
      <p className="text-xl font-semibold">{what}</p>
      <p className="text-sm text-muted">{about.join(' · ')}</p>
    </div>
  );
}
