// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment node
import type { ExportedTransaction, FlowReport } from '@fiscus/shared';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  decimal,
  fileName,
  safeText,
  type Sheet,
  toCsv,
  toXlsx,
  transactionsSheet,
} from './export.js';
import { linesOf } from './flow-report.js';
import { flowSheet } from './report-sheets.js';

const sheet: Sheet = {
  name: 'Spending',
  about: ['Spending by merchant', 'Last month'],
  columns: [
    { title: 'Merchant', width: 20 },
    { title: 'Day', width: 12 },
    { title: 'Total', width: 12 },
  ],
  rows: [
    ['=HYPERLINK("http://x")', { date: '2026-12-01' }, { minor: -123_456, currency: 'USD' }],
    ['Paws & Co, "Ltd"', null, { minor: 5, currency: 'USD' }],
  ],
};

describe('export', () => {
  it('writes amounts as plain decimals, in the currency’s own units', () => {
    expect(decimal(-1234, 'USD')).toBe('-12.34');
    expect(decimal(-5, 'USD')).toBe('-0.05');
    expect(decimal(1500, 'JPY')).toBe('1500');
    expect(decimal(12345, 'KWD')).toBe('12.345');
  });

  it('writes CSV any program reads, with nothing it would run', () => {
    expect(toCsv(sheet)).toBe(
      '﻿Merchant,Day,Total\r\n' +
        '"\'=HYPERLINK(""http://x"")",2026-12-01,-1234.56\r\n' +
        '"Paws & Co, ""Ltd""",,0.05\r\n',
    );
    for (const s of ['+1', '-2', '@cmd', '\tx']) expect(safeText(s)).toBe(`'${s}`);
    expect(safeText('Coffee = good')).toBe('Coffee = good');
  });

  it('writes a workbook with numbers, dates and text, and no formulas', async () => {
    const zip = unzipSync(
      new Uint8Array(
        await (await toXlsx([sheet, sheet].map((s, i) => ({ ...s, name: `S${i}` })))).arrayBuffer(),
      ),
    );
    const files = Object.keys(zip);
    expect(files.filter((f) => /worksheets\/sheet\d+\.xml$/.test(f))).toHaveLength(2);
    const xml = strFromU8(zip[files.find((f) => /worksheets\/sheet1\.xml$/.test(f))!]!);
    expect(xml).toContain('<v>-1234.56</v>');
    // December 1, 2026 as Excel counts days, whatever the time zone here.
    expect(xml).toContain('<v>46357</v>');
    expect(xml).not.toContain('<f>');
    const text = files
      .filter((f) => f.endsWith('.xml'))
      .map((f) => strFromU8(zip[f]!))
      .join('');
    expect(text).toContain('=HYPERLINK(');
    expect(text).toContain('Paws &amp; Co');
  });

  it('has a column for private notes only when they were asked for', () => {
    const t = {
      date: '2026-12-01',
      name: 'Shop',
      originalDescription: 'SHOP 12',
      amountMinor: -100,
      currency: 'USD',
      account: null,
      category: 'Gifts',
      group: 'Gifts and giving',
      tags: [],
      people: ['Ada'],
      sharedNote: null,
      privateNote: 'A surprise',
      reviewed: true,
      excluded: false,
      transfer: false,
      pending: false,
    } satisfies ExportedTransaction;
    expect(toCsv(transactionsSheet([t], [], false))).not.toContain('surprise');
    const asked = transactionsSheet([t], [], true);
    expect(toCsv(asked)).toContain('A surprise');
    expect(asked.rows[0]).toHaveLength(asked.columns.length);
  });

  it('puts groups in a column, so the total isn’t counted twice', () => {
    const row = (key: string, group: string | null, a: number) => ({
      key,
      name: key,
      group,
      amountMinor: a,
      beforeMinor: null,
      averageMinor: a,
      transactions: 1,
      periods: [[1, a]] as [number, number][],
    });
    const rows = [
      row('Rent', 'Home', 900),
      row('Power', 'Home', 100),
      row('Uncategorized', null, 50),
    ];
    const report = {
      currency: 'USD',
      range: { comparison: null },
      buckets: [
        { start: '2026-11-01', end: '2026-11-30', partial: false, amountMinor: null },
        { start: '2026-12-01', end: '2026-12-31', partial: false, amountMinor: 1_050 },
      ],
      totals: { amountMinor: 1_050, beforeMinor: null, averageMinor: 1_050, transactions: 3 },
      rows,
      severalTags: null,
    } as unknown as FlowReport;
    const s = flowSheet(
      report,
      'Spending',
      'category',
      linesOf(rows, 'category'),
      (b) => b.start,
      [],
    );
    expect(s.columns.map((c) => c.title)).toEqual([
      'Group',
      'Category',
      '2026-12-01',
      'Average',
      'Total',
    ]);
    const body = s.rows.slice(0, -1).map((r) => (r.at(-1) as { minor: number }).minor);
    expect(body.reduce((a, b) => a + b, 0)).toBe(
      (s.rows.at(-1)!.at(-1) as { minor: number }).minor,
    );
    expect(s.rows.every((r) => r.length === s.columns.length)).toBe(true);
  });

  it('names the file for what it is and when', () => {
    expect(fileName('Net worth', '2026-12-29', 'xlsx')).toBe('fiscus-net-worth-2026-12-29.xlsx');
  });
});
