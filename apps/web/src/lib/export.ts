// SPDX-License-Identifier: AGPL-3.0-or-later
import { type ExportedTransaction, minorUnitExponent } from '@fiscus/shared';

// Files made in the browser from what a report shows (#162, reports walkthrough R12): the api gives
// the transactions, as the reader sees them, and nothing is kept on the server.

/** A cell: text, money in minor units, a calendar date, or nothing. */
export type Cell = string | null | { minor: number; currency: string } | { date: string };

export interface Sheet {
  /** The tab's name. */
  name: string;
  /** What this is, above the table: whose view, when, narrowed to what. */
  about: string[];
  columns: { title: string; width: number }[];
  rows: Cell[][];
}

export const money = (minor: number | null, currency: string): Cell =>
  minor === null ? null : { minor, currency };

/** An amount in minor units as a plain decimal ("-12.34"), never through a float. */
export function decimal(minor: number, currency: string): string {
  const exponent = minorUnitExponent(currency);
  const digits = String(Math.abs(minor)).padStart(exponent + 1, '0');
  const sign = minor < 0 ? '-' : '';
  return exponent === 0
    ? `${sign}${digits}`
    : `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/**
 * Text a spreadsheet can't run: a merchant's name is someone else's text, and one starting with
 * = + - @, a tab or a return would be a formula. A leading apostrophe stops it (OWASP).
 */
export const safeText = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);

/** RFC 4180: quote a field holding a comma, quote or line break, doubling any quotes. */
const field = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

const plain = (c: Cell): string =>
  c === null
    ? ''
    : typeof c === 'string'
      ? safeText(c)
      : 'date' in c
        ? c.date
        : decimal(c.minor, c.currency);

/** One sheet as CSV: the table alone, so other programs can read it. Excel needs the BOM. */
export const toCsv = (s: Sheet): string =>
  `\uFEFF${[s.columns.map((c) => c.title), ...s.rows.map((r) => r.map(plain))]
    .map((r) => `${r.map(field).join(',')}\r\n`)
    .join('')}`;

/** Sheets as an Excel workbook: amounts are numbers, dates are dates, text is only ever text. */
export async function toXlsx(sheets: Sheet[]): Promise<Blob> {
  // Only fetched when someone exports.
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const cell = (c: Cell) => {
    if (c === null || c === '') return null;
    if (typeof c === 'string') return { value: c, type: String };
    if ('date' in c) {
      return { value: new Date(`${c.date}T00:00:00Z`), type: Date, format: 'yyyy-mm-dd' };
    }
    const exponent = minorUnitExponent(c.currency);
    return {
      value: Number(decimal(c.minor, c.currency)),
      type: Number,
      format: exponent === 0 ? '#,##0' : `#,##0.${'0'.repeat(exponent)}`,
    };
  };
  return writeXlsxFile(
    sheets.map((s) => ({
      sheet: s.name,
      columns: s.columns.map((c) => ({ width: c.width })),
      data: [
        ...s.about.map((line, i) => [
          { value: line, type: String, ...(i === 0 ? { fontWeight: 'bold' as const } : {}) },
        ]),
        [],
        s.columns.map((c) => ({ value: c.title, type: String, fontWeight: 'bold' as const })),
        ...s.rows.map((r) => r.map(cell)),
      ],
    })),
  ).toBlob();
}

/** The transactions behind a report, or a filtered list. */
export function transactionsSheet(
  rows: ExportedTransaction[],
  about: string[],
  privateNotes: boolean,
): Sheet {
  const yes = (b: boolean) => (b ? 'yes' : '');
  return {
    name: 'Transactions',
    about,
    columns: [
      { title: 'Date', width: 12 },
      { title: 'Name', width: 30 },
      { title: 'Amount', width: 14 },
      { title: 'Currency', width: 9 },
      { title: 'Category', width: 20 },
      { title: 'Group', width: 18 },
      { title: 'Account', width: 24 },
      { title: 'For', width: 18 },
      { title: 'Tags', width: 18 },
      { title: 'Note', width: 28 },
      ...(privateNotes ? [{ title: 'Your private note', width: 28 }] : []),
      { title: 'Bank’s description', width: 36 },
      { title: 'Reviewed', width: 9 },
      { title: 'Excluded', width: 9 },
      { title: 'Transfer', width: 9 },
      { title: 'Pending', width: 9 },
    ],
    rows: rows.map((r) => [
      { date: r.date },
      r.name,
      { minor: r.amountMinor, currency: r.currency },
      r.currency,
      r.category,
      r.group,
      r.account,
      r.people.join(', '),
      r.tags.join(', '),
      r.sharedNote,
      ...(privateNotes ? [r.privateNote] : []),
      r.originalDescription,
      yes(r.reviewed),
      yes(r.excluded),
      yes(r.transfer),
      yes(r.pending),
    ]),
  };
}

/** "fiscus-spending-2026-12-29.xlsx": what it is and the day it was made. */
export const fileName = (what: string, today: string, extension: string) =>
  `fiscus-${what.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${today}.${extension}`;

export function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // Safari reads it after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
