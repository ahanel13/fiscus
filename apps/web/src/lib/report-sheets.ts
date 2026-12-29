// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CashFlow, FlowReport, FlowReportBy, NetWorthReport } from '@fiscus/shared';
import { TYPE_LABELS } from './accounts.js';
import { type Cell, money, type Sheet } from './export.js';
import type { Line } from './flow-report.js';

// Each report's table as a sheet (reports walkthrough R12): the same numbers as on screen, with
// every period rather than only the open one.

const PERIOD = 13;

export function cashFlowSheet(
  flow: CashFlow,
  contributions: string | null,
  nameOf: (b: CashFlow['buckets'][number]) => string,
  about: string[],
): Sheet {
  const c = flow.currency;
  const row = (
    label: Cell[],
    t: {
      [K in 'incomeMinor' | 'contributionsMinor' | 'spendingMinor' | 'netMinor']: number | null;
    },
  ): Cell[] => [
    ...label,
    money(t.incomeMinor, c),
    ...(contributions ? [money(t.contributionsMinor, c)] : []),
    money(t.spendingMinor, c),
    money(t.netMinor, c),
  ];
  return {
    name: 'Cash flow',
    about,
    columns: [
      { title: 'Period', width: 24 },
      { title: 'From', width: 12 },
      { title: 'To', width: 12 },
      { title: 'Money in', width: PERIOD },
      ...(contributions ? [{ title: contributions, width: PERIOD }] : []),
      { title: 'Money out', width: PERIOD },
      { title: 'Net', width: PERIOD },
    ],
    rows: [
      ...flow.buckets
        .filter((b) => b.incomeMinor !== null)
        .map((b) => row([nameOf(b), { date: b.start }, { date: b.end }], b)),
      row(['Total', { date: flow.range.from }, { date: flow.range.to }], flow.totals),
      ...(flow.averages.netMinor === null
        ? []
        : [row([`Average a ${flow.range.granularity ?? 'month'}`, null, null], flow.averages)]),
    ],
  };
}

const BY: Record<FlowReportBy, string> = {
  category: 'Category',
  merchant: 'Merchant',
  tag: 'Tag',
  person: 'Who it’s for',
};

export function flowSheet(
  report: FlowReport,
  name: string,
  by: FlowReportBy,
  lines: Line[],
  nameOf: (b: FlowReport['buckets'][number]) => string,
  about: string[],
): Sheet {
  const c = report.currency;
  const shown = report.buckets.map((b, i) => ({ b, i })).filter(({ b }) => b.amountMinor !== null);
  const compared = report.range.comparison !== null && report.range.comparison !== undefined;
  const grouped = lines.some((l) => l.children.length > 0);
  const row = (group: string | null, l: Line): Cell[] => [
    ...(grouped ? [group] : []),
    l.name,
    ...shown.map(({ i }) => money(l.periods.get(i) ?? 0, c)),
    money(l.averageMinor, c),
    money(l.amountMinor, c),
    ...(compared ? [money(l.beforeMinor, c)] : []),
  ];
  return {
    name,
    about: [
      ...about,
      ...(report.severalTags
        ? [
            'A transaction with more than one tag counts under each, so tags come to more than the total.',
          ]
        : []),
    ],
    columns: [
      ...(grouped ? [{ title: 'Group', width: 20 }] : []),
      { title: BY[by], width: 28 },
      ...shown.map(({ b }) => ({ title: nameOf(b), width: PERIOD })),
      { title: 'Average', width: PERIOD },
      { title: 'Total', width: PERIOD },
      ...(compared ? [{ title: 'Before', width: PERIOD }] : []),
    ],
    rows: [
      // Groups aren't rows of their own: adding the column up would count them twice.
      ...lines.flatMap((l) =>
        l.children.length ? l.children.map((k) => row(l.name, k)) : [row(null, l)],
      ),
      [
        ...(grouped ? [null] : []),
        'Total',
        ...shown.map(({ b }) => money(b.amountMinor, c)),
        money(report.totals.averageMinor, c),
        money(report.totals.amountMinor, c),
        ...(compared ? [money(report.totals.beforeMinor, c)] : []),
      ],
    ],
  };
}

export function netWorthSheet(
  report: NetWorthReport,
  ownerOf: (owner: string | null) => string,
  nameOf: (p: NetWorthReport['periods'][number]) => string,
  totals: (number | null)[],
  about: string[],
): Sheet {
  const c = report.currency;
  const from = totals.findIndex((t) => t !== null);
  const shown = report.periods.map((p, i) => ({ p, i })).slice(Math.max(0, from));
  return {
    name: 'Net worth',
    about: [...about, 'What each account was worth at the end of each period.'],
    columns: [
      { title: 'Account', width: 28 },
      { title: 'Type', width: 22 },
      { title: 'Whose', width: 16 },
      ...shown.map(({ p }) => ({ title: nameOf(p), width: PERIOD })),
    ],
    rows: [
      ...report.accounts.map((a) => [
        a.name,
        TYPE_LABELS[a.type],
        ownerOf(a.owner),
        ...shown.map(({ i }) => money(a.valuesMinor[i] ?? null, c)),
      ]),
      ['Net worth', null, null, ...shown.map(({ i }) => money(totals[i] ?? null, c))],
    ],
  };
}
