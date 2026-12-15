// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type ActivityType,
  type BrokerageStatement,
  cleanTicker,
  isCashLike,
  lastFour,
  parseNumber,
  parseUsDate,
  rowId,
  type StatementAccount,
  type StatementActivity,
  type StatementFormat,
  type StatementPosition,
  type StatementSecurity,
  toMinor,
} from './brokerage.js';
import { parseCsv } from './csv.js';
import { OFX_LIMITS } from './ofx.js';

// Fidelity's and Vanguard's CSV downloads (#142), read by their column names, so a column
// moved or added doesn't break them:
// - Fidelity Positions ("Portfolio_Positions_Dec-14-2026.csv"): one row per holding per account,
//   the core money market fund marked "SPAXX**", then notes and "Date downloaded …".
// - Fidelity Activity & Orders ("History_for_Account_….csv", "Accounts_History.csv"): a few
//   lines before the header "Run Date,…,Action,Symbol,…,Amount ($),…", then notes.
// - Vanguard ("OfxDownload.csv"): holdings ("Account Number,Investment Name,Symbol,Shares,…"),
//   then transactions ("Account Number,Trade Date,…,Transaction Type,…,Net Amount,…").
// Each brokerage's wording of a transaction is mapped to a type by its words; what isn't
// recognized is classed by its shares and cash, and a stock split is left to the positions.

export class StatementError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
    this.name = 'StatementError';
  }
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

interface Section {
  /** Normalized header name → column. */
  col: Map<string, number>;
  rows: string[][];
  lines: number[];
}

/** The CSV from the line `start` (0-based) up to the next blank line, read by its header. */
function section(lines: string[], start: number): Section {
  let end = start + 1;
  while (end < lines.length && lines[end]!.trim() !== '') end++;
  const table = parseCsv(lines.slice(start, end).join('\n'));
  return {
    col: new Map(table.headers.map((h, i) => [norm(h), i])),
    rows: table.rows,
    lines: table.lines.map((l) => l + start),
  };
}

const cell = (s: Section, row: string[], ...names: string[]) => {
  for (const n of names) {
    const i = s.col.get(n);
    if (i !== undefined) return (row[i] ?? '').trim();
  }
  return '';
};

/** The line (0-based) whose fields include all of `names`, normalized. */
function findHeader(lines: string[], names: string[], from = 0): number {
  for (let i = from; i < lines.length; i++) {
    const fields = new Set(lines[i]!.split(/[,\t;]/).map((f) => norm(f.replace(/^"|"$/g, ''))));
    if (names.every((n) => fields.has(n))) return i;
  }
  return -1;
}

/** Which brokerage CSV this is, or null for one that isn't. */
export function detectBrokerageCsv(text: string): StatementFormat | null {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .slice(0, 60);
  if (findHeader(lines, ['rundate', 'action', 'symbol']) >= 0) return 'fidelity_activity';
  if (findHeader(lines, ['accountnumber', 'symbol', 'currentvalue']) >= 0) {
    return 'fidelity_positions';
  }
  if (
    findHeader(lines, ['investmentname', 'symbol', 'shares']) >= 0 ||
    findHeader(lines, ['tradedate', 'transactiontype', 'netamount']) >= 0
  ) {
    return 'vanguard';
  }
  return null;
}

interface Options {
  /** The household's today: the positions' date when the file doesn't say. */
  today: string;
}

/** Reads a Fidelity or Vanguard CSV. Throws StatementError for one that isn't either. */
export function parseBrokerageCsv(input: string, options: Options): BrokerageStatement {
  if (input.length > OFX_LIMITS.bytes) throw new StatementError('The file is over 20 MB', 1);
  const text = input.replace(/^\uFEFF/, '');
  const format = detectBrokerageCsv(text);
  const lines = text.split(/\r?\n/);
  switch (format) {
    case 'fidelity_positions':
      return fidelityPositions(lines, options);
    case 'fidelity_activity':
      return fidelityActivity(lines);
    case 'vanguard':
      return vanguard(lines, options);
    default:
      throw new StatementError('This isn’t a Fidelity or Vanguard file Fiscus reads', 1);
  }
}

// ── Accounts ─────────────────────────────────────────────────────────────────────────────────

class Accounts {
  readonly byId = new Map<string, StatementAccount>();
  #keys = new Set<string>();
  constructor(readonly prefix: string) {}

  get(id: string, name: string | null): StatementAccount {
    let a = this.byId.get(id);
    if (!a) {
      const mask = lastFour(id);
      let key = `${this.prefix}-${mask ?? 'account'}`;
      for (let k = 2; this.#keys.has(key); k++) key = `${this.prefix}-${mask ?? 'account'}-${k}`;
      this.#keys.add(key);
      a = {
        key,
        mask,
        name: name || null,
        currency: 'USD',
        positions: null,
        cashMinor: null,
        asOf: null,
        activity: [],
      };
      this.byId.set(id, a);
    }
    return a;
  }

  list(): StatementAccount[] {
    const out = [...this.byId.values()];
    for (const a of out) {
      a.activity.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    }
    return out;
  }
}

const security = (ticker: string | null, name: string, type: StatementSecurity['type']) => ({
  ticker,
  cusip: null,
  name: (name || ticker || 'Unknown').replace(/\s+/g, ' ').trim().slice(0, 200),
  type,
});

function position(
  ticker: string | null,
  name: string,
  quantity: number,
  price: number | null,
  value: number | null,
  cost: number | null,
): StatementPosition {
  return {
    security: security(ticker, name, 'other'),
    quantity,
    price,
    valueMinor: toMinor(value),
    costBasisMinor: toMinor(cost),
  };
}

/** A position's row as cash, when it's the account's money market fund or plain cash. */
function addCash(a: StatementAccount, value: number | null) {
  a.positions ??= [];
  a.cashMinor = (a.cashMinor ?? 0) + (toMinor(value) ?? 0);
}

// ── Fidelity ─────────────────────────────────────────────────────────────────────────────────

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function fidelityPositions(lines: string[], options: Options): BrokerageStatement {
  const at = findHeader(lines, ['accountnumber', 'symbol', 'currentvalue']);
  const s = section(lines, at);
  // "Date downloaded Dec-14-2026 10:15 a.m ET", among the notes after the table.
  const downloaded = lines
    .map((l) => /Date downloaded\s+([A-Za-z]{3})-(\d{1,2})-(\d{4})/i.exec(l))
    .find(Boolean);
  const month = downloaded ? MONTHS[downloaded[1]!.toLowerCase()] : undefined;
  const asOf =
    downloaded && month
      ? parseUsDate(`${downloaded[3]}-${month}-${downloaded[2]!.padStart(2, '0')}`)
      : options.today;
  const accounts = new Accounts('fidelity');
  const problems: BrokerageStatement['problems'] = [];
  s.rows.forEach((row, i) => {
    const id = cell(s, row, 'accountnumber');
    const symbol = cell(s, row, 'symbol');
    // Notes after the table fill only the first column.
    if (!id || !symbol) return;
    const a = accounts.get(id, cell(s, row, 'accountname'));
    a.asOf = asOf;
    a.positions ??= [];
    const description = cell(s, row, 'description');
    const value = parseNumber(cell(s, row, 'currentvalue'));
    if (/^pending activity$/i.test(symbol)) return;
    if (isCashLike(symbol, description)) {
      addCash(a, value);
      return;
    }
    const quantity = parseNumber(cell(s, row, 'quantity'));
    if (quantity === null) {
      problems.push({ line: s.lines[i]!, message: 'A holding has no quantity' });
      return;
    }
    a.positions.push(
      position(
        cleanTicker(symbol),
        description,
        quantity,
        parseNumber(cell(s, row, 'lastprice')),
        value,
        parseNumber(cell(s, row, 'costbasistotal', 'costbasis')),
      ),
    );
  });
  for (const a of accounts.byId.values()) a.cashMinor ??= 0;
  return { format: 'fidelity_positions', accounts: accounts.list(), problems };
}

/** What a Fidelity action ("YOU BOUGHT …", "DIVIDEND RECEIVED …") is. */
function fidelityType(action: string): ActivityType | 'sweep' | 'split' | null {
  const a = action.toUpperCase();
  if (/REDEMPTION FROM CORE|PURCHASE INTO CORE|CORE ACCOUNT/.test(a)) return 'sweep';
  if (/SPLIT/.test(a)) return 'split';
  if (/REINVESTMENT|YOU BOUGHT|^BOUGHT|^BUY/.test(a)) return 'buy';
  if (/YOU SOLD|^SOLD|^SELL/.test(a)) return 'sell';
  if (/DIVIDEND|CAP GAIN|CAPITAL GAIN/.test(a)) return 'dividend';
  if (/INTEREST/.test(a)) return 'interest';
  if (/FEE|CHARGE/.test(a)) return 'fee';
  if (/RECEIVED|CONTRIBUTION|DEPOSIT|TRANSFERRED FROM|TRANSFER IN/.test(a)) return 'deposit';
  if (/PAID|DISTRIBUTION|WITHDRAWAL|TRANSFERRED TO|TRANSFER OUT|DEBIT/.test(a)) {
    return 'withdrawal';
  }
  return null;
}

function fidelityActivity(lines: string[]): BrokerageStatement {
  const at = findHeader(lines, ['rundate', 'action', 'symbol']);
  const s = section(lines, at);
  const accounts = new Accounts('fidelity');
  const problems: BrokerageStatement['problems'] = [];
  const seen = new Map<string, number>();
  s.rows.forEach((row, i) => {
    const date = parseUsDate(cell(s, row, 'rundate'));
    if (!date) return;
    const name = cell(s, row, 'account');
    const id = cell(s, row, 'accountnumber') || name || 'account';
    const a = accounts.get(id, name);
    const action = cell(s, row, 'action');
    const r = classify(
      fidelityType(action),
      cleanTicker(cell(s, row, 'symbol')),
      cell(s, row, 'description') || action,
      parseNumber(cell(s, row, 'quantity')),
      parseNumber(cell(s, row, 'price', 'price$')),
      parseNumber(cell(s, row, 'amount', 'amount$')),
      (parseNumber(cell(s, row, 'commission', 'commission$')) ?? 0) +
        (parseNumber(cell(s, row, 'fees', 'fees$')) ?? 0),
    );
    if (r === 'split') {
      problems.push({ line: s.lines[i]!, message: 'A split is left to the positions' });
      return;
    }
    if (!r) return;
    a.activity.push({
      ...r,
      id: rowId(
        'fidelity',
        [id, date, action, r.security?.ticker ?? null, r.quantity, r.amountMinor],
        seen,
      ),
      date,
      description: action.replace(/\s+/g, ' ').trim().slice(0, 200),
    });
  });
  return { format: 'fidelity_activity', accounts: accounts.list(), problems };
}

// ── Vanguard ─────────────────────────────────────────────────────────────────────────────────

/** What a Vanguard transaction type ("Buy", "Capital gain (LT)", "Sweep in") is. */
function vanguardType(kind: string): ActivityType | 'sweep' | 'split' | null {
  const k = kind.toLowerCase().trim();
  if (k.startsWith('sweep')) return 'sweep';
  if (k.includes('split')) return 'split';
  if (k === 'buy' || k === 'reinvestment' || k.startsWith('exchange (incoming)')) return 'buy';
  if (k === 'sell' || k.startsWith('exchange (outgoing)')) return 'sell';
  if (k === 'dividend' || k.startsWith('capital gain')) return 'dividend';
  if (k.startsWith('interest')) return 'interest';
  if (k.startsWith('fee')) return 'fee';
  if (k.includes('incoming') || k === 'funds received' || k.startsWith('contribution')) {
    return 'deposit';
  }
  if (k.includes('outgoing') || k.startsWith('withdrawal') || k.startsWith('distribution')) {
    return 'withdrawal';
  }
  return null;
}

function vanguard(lines: string[], options: Options): BrokerageStatement {
  const accounts = new Accounts('vanguard');
  const problems: BrokerageStatement['problems'] = [];
  const held = findHeader(lines, ['investmentname', 'symbol', 'shares']);
  if (held >= 0) {
    const s = section(lines, held);
    for (const row of s.rows) {
      const id = cell(s, row, 'accountnumber');
      if (!id) continue;
      const a = accounts.get(id, null);
      a.asOf = options.today;
      a.positions ??= [];
      a.cashMinor ??= 0;
      const symbol = cell(s, row, 'symbol');
      const name = cell(s, row, 'investmentname');
      const value = parseNumber(cell(s, row, 'totalvalue'));
      if (isCashLike(symbol, name)) {
        addCash(a, value);
        continue;
      }
      const quantity = parseNumber(cell(s, row, 'shares'));
      if (quantity === null) continue;
      a.positions.push(
        position(
          cleanTicker(symbol),
          name,
          quantity,
          parseNumber(cell(s, row, 'shareprice')),
          value,
          null,
        ),
      );
    }
  }
  const traded = findHeader(lines, ['tradedate', 'transactiontype', 'netamount']);
  if (traded >= 0) {
    const s = section(lines, traded);
    const seen = new Map<string, number>();
    s.rows.forEach((row, i) => {
      const date = parseUsDate(cell(s, row, 'tradedate'));
      const id = cell(s, row, 'accountnumber');
      if (!date || !id) return;
      const a = accounts.get(id, null);
      const kind = cell(s, row, 'transactiontype');
      const r = classify(
        vanguardType(kind),
        cleanTicker(cell(s, row, 'symbol')),
        cell(s, row, 'investmentname'),
        parseNumber(cell(s, row, 'shares')),
        parseNumber(cell(s, row, 'shareprice')),
        parseNumber(cell(s, row, 'netamount')),
        parseNumber(cell(s, row, 'commissionsandfees')) ?? 0,
      );
      if (r === 'split') {
        problems.push({ line: s.lines[i]!, message: 'A split is left to the positions' });
        return;
      }
      if (!r) return;
      const description = cell(s, row, 'transactiondescription') || kind;
      a.activity.push({
        ...r,
        id: rowId(
          'vanguard',
          [id, date, kind, r.security?.ticker ?? null, r.quantity, r.amountMinor],
          seen,
        ),
        date,
        description: description.replace(/\s+/g, ' ').trim().slice(0, 200),
      });
    });
  }
  if (held < 0 && traded < 0) throw new StatementError('This Vanguard file has no table', 1);
  return { format: 'vanguard', accounts: accounts.list(), problems };
}

// ── Both ─────────────────────────────────────────────────────────────────────────────────────

type Classified = Omit<StatementActivity, 'id' | 'date' | 'description'>;

/**
 * A row as activity: its type by the brokerage's words, else by its shares and cash. Sweeps to
 * and from the money market cash are left out; a dividend on it is interest on cash.
 */
function classify(
  named: ActivityType | 'sweep' | 'split' | null,
  ticker: string | null,
  name: string,
  shares: number | null,
  price: number | null,
  amount: number | null,
  fees: number,
): Classified | 'split' | null {
  if (named === 'sweep') return null;
  if (named === 'split') return 'split';
  const cash = !ticker || isCashLike(ticker, name);
  const amountMinor = toMinor(amount) ?? 0;
  let type = named;
  if (cash && (type === 'buy' || type === 'sell')) return null;
  if (!type) {
    if (!cash && shares !== null && shares !== 0) type = shares > 0 ? 'buy' : 'sell';
    else if (amountMinor !== 0) type = amountMinor > 0 ? 'deposit' : 'withdrawal';
    else return null;
  }
  if (cash && type === 'dividend') type = 'interest';
  // Shares moved in or out with no cash: a transfer of the security, not money.
  if (!cash && shares && amountMinor === 0 && (type === 'deposit' || type === 'withdrawal')) {
    type = shares > 0 ? 'transfer_in' : 'transfer_out';
  }
  const holdsShares = type === 'buy' || type === 'sell' || type.startsWith('transfer');
  return {
    type,
    security:
      cash || (!holdsShares && type !== 'dividend' && type !== 'fee')
        ? null
        : security(ticker, name, 'other'),
    quantity: holdsShares && shares !== null ? Math.abs(shares) : null,
    price: holdsShares ? price : null,
    amountMinor,
    feesMinor: toMinor(Math.abs(fees)) ?? 0,
  };
}
