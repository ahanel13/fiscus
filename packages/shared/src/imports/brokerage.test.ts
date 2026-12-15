// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanTicker, isCashLike, parseNumber, parseUsDate, rowId } from './brokerage.js';
import { detectBrokerageCsv, parseBrokerageCsv, StatementError } from './brokerage-csv.js';
import { decodeOfx, OfxError, parseOfx } from './ofx.js';
import { parseOfxInvestments } from './ofx-investments.js';

// Every fixture is synthetic: made up in each brokerage's layout, never a real statement.
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const today = '2026-12-14';

describe('OFX investment statements (#142)', () => {
  const statement = parseOfxInvestments(
    decodeOfx(new TextEncoder().encode(fixture('brokerage.qfx'))),
  );
  const account = statement.accounts[0]!;

  it('reads the account, its positions and its cash, the core money market as cash', () => {
    expect(statement.format).toBe('ofx');
    expect(statement.accounts).toHaveLength(1);
    expect(account).toMatchObject({
      key: 'ofx-5432',
      mask: '5432',
      currency: 'USD',
      asOf: '2026-12-12',
    });
    expect(JSON.stringify(statement)).not.toContain('98765432');
    expect(account.positions).toEqual([
      {
        security: {
          ticker: 'VTI',
          cusip: '922908769',
          name: 'VANGUARD INDEX FDS TOTAL STK MKT',
          type: 'stock',
        },
        quantity: 10.02,
        price: 310,
        valueMinor: 310_620,
        costBasisMinor: null,
      },
      {
        security: { ticker: 'AAPL', cusip: '037833100', name: 'APPLE INC', type: 'stock' },
        quantity: 6,
        price: 126,
        valueMinor: 75_600,
        costBasisMinor: null,
      },
    ]);
    // 1,002.54 of cash plus 1,500.25 in SPAXX.
    expect(account.cashMinor).toBe(250_279);
  });

  it('reads activity: cash effects signed, a reinvestment as income and a buy, sweeps left out', () => {
    const rows = account.activity.map((a) => [
      a.id,
      a.date,
      a.type,
      a.security?.ticker ?? null,
      a.quantity,
      a.amountMinor,
    ]);
    expect(rows).toEqual([
      ['T1', '2026-11-03', 'deposit', null, null, 500_000],
      ['T2', '2026-11-04', 'buy', 'VTI', 10, -300_505],
      ['T4', '2026-11-20', 'dividend', 'VTI', null, 1_234],
      ['T5', '2026-11-21', 'dividend', 'VTI', null, 600],
      ['T5:reinvest', '2026-11-21', 'buy', 'VTI', 0.02, -600],
      ['T7', '2026-12-02', 'transfer_in', 'AAPL', 5, 0],
      ['T6', '2026-12-03', 'sell', 'AAPL', 2, 49_900],
      ['T8', '2026-12-05', 'split', 'AAPL', 2, 0],
      ['T9', '2026-12-10', 'fee', 'VTI', null, -350],
    ]);
    expect(account.activity.find((a) => a.id === 'T2')!.feesMinor).toBe(5);
    expect(account.activity.find((a) => a.id === 'T6')!.feesMinor).toBe(100);
  });

  it('is what the bank import leaves out as an investment statement', () => {
    const bank = parseOfx(fixture('brokerage.qfx'));
    expect(bank.statements).toEqual([]);
    expect(bank.unsupported.map((u) => u.kind)).toEqual(['investment']);
  });

  it('refuses a file with no investment statement', () => {
    expect(() => parseOfxInvestments(fixture('bank.qfx'))).toThrow(OfxError);
  });
});

describe('Fidelity Positions CSV (#142)', () => {
  const s = parseBrokerageCsv(fixture('fidelity-positions.csv'), { today });

  it('reads each account’s holdings on the day downloaded, SPAXX** as cash', () => {
    expect(detectBrokerageCsv(fixture('fidelity-positions.csv'))).toBe('fidelity_positions');
    expect(s.accounts.map((a) => [a.key, a.name, a.asOf, a.cashMinor])).toEqual([
      ['fidelity-2222', 'Individual', '2026-12-12', 123_456],
      ['fidelity-5432', 'ROTH IRA', '2026-12-12', 0],
    ]);
    expect(
      s.accounts[0]!.positions!.map((p) => [
        p.security.ticker,
        p.quantity,
        p.price,
        p.valueMinor,
        p.costBasisMinor,
      ]),
    ).toEqual([
      ['VTI', 20, 310, 620_000, 580_000],
      ['FXAIX', 1000.5, 20, 2_001_000, 1_800_000],
    ]);
    // "--" is a basis Fidelity doesn't know.
    expect(s.accounts[1]!.positions![0]!.costBasisMinor).toBeNull();
    expect(JSON.stringify(s)).not.toContain('Z11112222');
  });
});

describe('Fidelity Activity CSV (#142)', () => {
  const s = parseBrokerageCsv(fixture('fidelity-activity.csv'), { today });
  const [individual, roth] = s.accounts;

  it('classes each action, keeps two identical buys, and leaves sweeps and splits out', () => {
    expect(detectBrokerageCsv(fixture('fidelity-activity.csv'))).toBe('fidelity_activity');
    expect(
      individual!.activity.map((a) => [
        a.date,
        a.type,
        a.security?.ticker ?? null,
        a.quantity,
        a.amountMinor,
      ]),
    ).toEqual([
      ['2026-11-15', 'deposit', null, null, 100_000],
      ['2026-11-16', 'withdrawal', null, null, -20_000],
      ['2026-11-20', 'sell', 'AAPL', 2, 49_948],
      ['2026-11-30', 'interest', null, null, 321],
      ['2026-12-05', 'buy', 'VTI', 0.05, -1_500],
      ['2026-12-05', 'dividend', 'VTI', null, 1_500],
      ['2026-12-10', 'buy', 'VTI', 2, -62_000],
      ['2026-12-10', 'buy', 'VTI', 2, -62_000],
    ]);
    const ids = individual!.activity.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(individual!.activity.find((a) => a.type === 'sell')!.feesMinor).toBe(52);
    expect(roth!.activity.map((a) => [a.type, a.security?.ticker, a.quantity])).toEqual([
      ['transfer_in', 'AAPL', 5],
    ]);
    expect(s.problems.map((p) => p.message)).toEqual(['A split is left to the positions']);
  });

  it('gives the same ids to the same file read twice', () => {
    const again = parseBrokerageCsv(fixture('fidelity-activity.csv'), { today });
    expect(again.accounts[0]!.activity.map((a) => a.id)).toEqual(
      individual!.activity.map((a) => a.id),
    );
  });

  it('has no positions: activity only', () => {
    expect(individual!.positions).toBeNull();
    expect(individual!.cashMinor).toBeNull();
  });
});

describe('Vanguard CSV (#142)', () => {
  const s = parseBrokerageCsv(fixture('vanguard.csv'), { today });
  const a = s.accounts[0]!;

  it('reads holdings and transactions, the settlement fund as cash', () => {
    expect(detectBrokerageCsv(fixture('vanguard.csv'))).toBe('vanguard');
    expect(a).toMatchObject({ key: 'vanguard-5678', asOf: today, cashMinor: 123_456 });
    expect(a.positions!.map((p) => [p.security.ticker, p.quantity])).toEqual([
      ['VTI', 15],
      ['VTIAX', 100.123],
    ]);
    expect(
      a.activity.map((x) => [
        x.date,
        x.type,
        x.security?.ticker ?? null,
        x.quantity,
        x.amountMinor,
      ]),
    ).toEqual([
      ['2026-11-05', 'dividend', 'VTIAX', null, 750],
      ['2026-11-10', 'deposit', null, null, 200_000],
      ['2026-11-25', 'dividend', 'VTIAX', null, 2_000],
      ['2026-11-25', 'buy', 'VTIAX', 0.571, -2_000],
      ['2026-11-28', 'interest', null, null, 456],
      ['2026-12-01', 'buy', 'VTI', 5, -150_000],
    ]);
    expect(s.problems.map((p) => p.message)).toEqual(['A split is left to the positions']);
  });
});

describe('brokerage files', () => {
  it('refuses a CSV that isn’t a brokerage’s', () => {
    expect(detectBrokerageCsv('Date,Description,Amount\n2026-01-01,Coffee,-3')).toBeNull();
    expect(() => parseBrokerageCsv('Date,Amount\n', { today })).toThrow(StatementError);
    expect(() => parseBrokerageCsv('x'.repeat(20 * 1024 * 1024 + 1), { today })).toThrow(
      'The file is over 20 MB',
    );
  });

  it('reads brokerage numbers, dates and tickers', () => {
    expect(parseNumber('"$1,234.50"'.slice(1, -1))).toBe(1234.5);
    expect(parseNumber('(4.00)')).toBe(-4);
    expect(parseNumber('+$1.20')).toBe(1.2);
    expect(parseNumber('--')).toBeNull();
    expect(parseUsDate('12/14/2026')).toBe('2026-12-14');
    expect(parseUsDate('2/30/2026')).toBeNull();
    expect(cleanTicker('SPAXX**')).toBe('SPAXX');
    expect(isCashLike('SPAXX**')).toBe(true);
    expect(isCashLike('VTI', 'VANGUARD TOTAL')).toBe(false);
    const seen = new Map<string, number>();
    expect(rowId('x', ['a', 1], seen)).not.toBe(rowId('x', ['a', 1], seen));
  });
});
