// SPDX-License-Identifier: AGPL-3.0-or-later
import type { SecurityType } from '../api/investments.js';
import { minorUnitExponent } from '../money.js';
import {
  type ActivityType,
  type BrokerageStatement,
  cleanTicker,
  isCashLike,
  lastFour,
  parseNumber,
  type StatementAccount,
  type StatementActivity,
  type StatementPosition,
  type StatementSecurity,
  toMinor,
} from './brokerage.js';
import { looksLikeOfx, OFX_LIMITS, OfxError, parseOfxDate, tokenizeOfx } from './ofx.js';

// OFX and QFX investment statements (#142, OFX 2.1.1 §13): what brokerages download "for
// Quicken". INVSTMTRS has the account (INVACCTFROM), its positions (INVPOSLIST), cash (INVBAL)
// and activity (INVTRANLIST); SECLIST, beside it, names each security by its CUSIP. Read with
// the bank parser's tokenizer into a small tree, then into a BrokerageStatement.

interface Node {
  name: string;
  line: number;
  value: string | null;
  children: Node[];
}

const child = (n: Node | undefined, name: string) => n?.children.find((c) => c.name === name);
const text = (n: Node | undefined, ...path: string[]): string | null => {
  let at = n;
  for (const name of path) at = child(at, name);
  return at?.value ?? null;
};
const all = (n: Node | undefined, name: string): Node[] =>
  n ? [...(n.name === name ? [n] : []), ...n.children.flatMap((c) => all(c, name))] : [];

/** Elements read in all: a file with more is refused rather than held in memory. */
const MAX_NODES = 500_000;

function tree(input: string): Node {
  const root: Node = { name: '#root', line: 1, value: null, children: [] };
  const stack: Node[] = [root];
  let count = 0;
  tokenizeOfx(input, {
    start(name, line) {
      if (++count > MAX_NODES) throw new OfxError('The file has too many entries', line);
      const node: Node = { name, line, value: null, children: [] };
      stack.at(-1)!.children.push(node);
      stack.push(node);
    },
    end(_name, _line, value) {
      const node = stack.pop()!;
      node.value = value;
    },
  });
  return root;
}

const SECURITY_TYPES: Record<string, SecurityType> = {
  STOCKINFO: 'stock',
  MFINFO: 'mutual_fund',
  DEBTINFO: 'bond',
  OPTINFO: 'option',
  OTHERINFO: 'other',
};
const POSITION_TYPES: Record<string, SecurityType> = {
  POSSTOCK: 'stock',
  POSMF: 'mutual_fund',
  POSDEBT: 'bond',
  POSOPT: 'option',
  POSOTHER: 'other',
};

const secKey = (n: Node | undefined) => {
  const id = text(n, 'UNIQUEID');
  return id ? `${text(n, 'UNIQUEIDTYPE') ?? ''}:${id}` : null;
};

/** Reads an OFX or QFX file's investment statements. Throws OfxError for a file it can't read. */
export function parseOfxInvestments(input: string): BrokerageStatement {
  const raw = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (raw.length > OFX_LIMITS.bytes) throw new OfxError('The file is over 20 MB', 1);
  if (!looksLikeOfx(raw)) throw new OfxError('This isn’t an OFX file', 1);
  const root = tree(raw);
  const problems: BrokerageStatement['problems'] = [];

  // SECLIST: each security by its id.
  const securities = new Map<string, StatementSecurity>();
  for (const list of all(root, 'SECLIST')) {
    for (const info of list.children) {
      const info2 = child(info, 'SECINFO');
      const key = secKey(child(info2, 'SECID'));
      if (!key) continue;
      const id = text(info2, 'SECID', 'UNIQUEID');
      securities.set(key, {
        ticker: cleanTicker(text(info2, 'TICKER')),
        cusip: text(info2, 'SECID', 'UNIQUEIDTYPE') === 'CUSIP' ? id : null,
        name: (text(info2, 'SECNAME') ?? id ?? 'Unknown').replace(/\s+/g, ' ').trim().slice(0, 200),
        type: SECURITY_TYPES[info.name] ?? 'other',
      });
    }
  }
  const securityOf = (n: Node | undefined, fallback: SecurityType): StatementSecurity | null => {
    const key = secKey(child(n, 'SECID'));
    if (!key) return null;
    return (
      securities.get(key) ?? {
        ticker: null,
        cusip: key.startsWith('CUSIP:') ? key.slice(6) : null,
        name: key.slice(key.indexOf(':') + 1),
        type: fallback,
      }
    );
  };

  const accounts: StatementAccount[] = [];
  const used = new Set<string>();
  for (const st of all(root, 'INVSTMTRS')) {
    const accountId = text(st, 'INVACCTFROM', 'ACCTID') ?? '';
    const mask = lastFour(accountId);
    const currency = (text(st, 'CURDEF') ?? 'USD').toUpperCase();
    const exponent = /^[A-Z]{3}$/.test(currency) ? minorUnitExponent(currency) : 2;
    const minor = (raw: string | null) => toMinor(parseNumber(raw), exponent);
    const asOf = parseOfxDate(text(st, 'DTASOF'));
    let key = `ofx-${mask ?? 'account'}`;
    for (let k = 2; used.has(key); k++) key = `ofx-${mask ?? 'account'}-${k}`;
    used.add(key);

    // Positions; a cash-like money market fund is the account's cash.
    let cash = minor(text(st, 'INVBAL', 'AVAILCASH')) ?? 0;
    const positions: StatementPosition[] = [];
    for (const pos of child(st, 'INVPOSLIST')?.children ?? []) {
      const inv = child(pos, 'INVPOS');
      const security = securityOf(inv, POSITION_TYPES[pos.name] ?? 'other');
      const units = parseNumber(text(inv, 'UNITS'));
      if (!security || units === null) {
        problems.push({ line: pos.line, message: 'A position has no security or quantity' });
        continue;
      }
      const price = parseNumber(text(inv, 'UNITPRICE'));
      const value = minor(text(inv, 'MKTVAL'));
      if (isCashLike(security.ticker, security.name)) {
        cash += value ?? toMinor(units * (price ?? 1), exponent)!;
        continue;
      }
      const short = text(inv, 'POSTYPE') === 'SHORT';
      positions.push({
        security,
        quantity: short ? -Math.abs(units) : units,
        price,
        valueMinor: value,
        costBasisMinor: null,
      });
    }
    const hasPositions = child(st, 'INVPOSLIST') !== undefined || child(st, 'INVBAL') !== undefined;

    const activity: StatementActivity[] = [];
    for (const t of child(st, 'INVTRANLIST')?.children ?? []) {
      if (t.name === 'DTSTART' || t.name === 'DTEND') continue;
      activity.push(...readActivity(t, securityOf, minor, problems));
    }
    activity.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));

    accounts.push({
      key,
      mask,
      name: null,
      currency,
      positions: hasPositions ? positions : null,
      cashMinor: hasPositions ? cash : null,
      asOf,
      activity,
    });
  }
  if (accounts.length === 0) {
    throw new OfxError('This file has no investment statement', 1);
  }
  return { format: 'ofx', accounts, problems };
}

const BUYS = new Set(['BUYSTOCK', 'BUYMF', 'BUYDEBT', 'BUYOPT', 'BUYOTHER']);
const SELLS = new Set(['SELLSTOCK', 'SELLMF', 'SELLDEBT', 'SELLOPT', 'SELLOTHER']);
const TYPE_OF: Record<string, SecurityType> = {
  BUYSTOCK: 'stock',
  SELLSTOCK: 'stock',
  BUYMF: 'mutual_fund',
  SELLMF: 'mutual_fund',
  BUYDEBT: 'bond',
  SELLDEBT: 'bond',
  BUYOPT: 'option',
  SELLOPT: 'option',
};

/** One INVTRANLIST entry: none for one that moves nothing in or out, two for a reinvestment. */
function readActivity(
  t: Node,
  securityOf: (n: Node | undefined, fallback: SecurityType) => StatementSecurity | null,
  minor: (raw: string | null) => number | null,
  problems: BrokerageStatement['problems'],
): StatementActivity[] {
  // Buys and sells keep their details one level down, in INVBUY or INVSELL.
  const body = child(t, 'INVBUY') ?? child(t, 'INVSELL') ?? t;
  const tran = child(body, 'INVTRAN') ?? child(t, 'STMTTRN');
  const id = text(tran, 'FITID');
  const date = parseOfxDate(text(tran, 'DTTRADE') ?? text(tran, 'DTPOSTED'));
  if (!id || !date) {
    problems.push({ line: t.line, message: 'A transaction has no id or date' });
    return [];
  }
  const memo = (text(tran, 'MEMO') ?? text(tran, 'NAME') ?? '').replace(/\s+/g, ' ').trim();
  const fees =
    (minor(text(body, 'COMMISSION')) ?? 0) +
    (minor(text(body, 'FEES')) ?? 0) +
    (minor(text(body, 'TAXES')) ?? 0) +
    (minor(text(body, 'LOAD')) ?? 0);
  const security = securityOf(body, TYPE_OF[t.name] ?? 'other');
  const units = parseNumber(text(body, 'UNITS'));
  const price = parseNumber(text(body, 'UNITPRICE'));
  const total = minor(text(body, 'TOTAL'));
  const out = (type: ActivityType, amountMinor: number, sec = security): StatementActivity => ({
    id,
    date,
    type,
    security: sec,
    quantity: units === null ? null : Math.abs(units),
    price,
    amountMinor,
    feesMinor: fees,
    description: memo.slice(0, 200),
  });
  const cashLike = security !== null && isCashLike(security.ticker, security.name);

  if (BUYS.has(t.name) || SELLS.has(t.name)) {
    // Sweeps between the cash and its money market fund move nothing.
    if (cashLike) return [];
    const sell = SELLS.has(t.name);
    const amount =
      total ?? (units !== null && price !== null ? toMinor(Math.abs(units) * price)! : null);
    if (amount === null || !security) {
      problems.push({ line: t.line, message: 'A trade has no security or amount' });
      return [];
    }
    // TOTAL is negative for a buy and positive for a sell; some brokerages leave the sign off.
    return [out(sell ? 'sell' : 'buy', sell ? Math.abs(amount) : -Math.abs(amount))];
  }
  switch (t.name) {
    case 'REINVEST': {
      // Income that bought more shares: the income in, then a buy with it.
      const amount = Math.abs(total ?? 0);
      const kind = text(t, 'INCOMETYPE') === 'INTEREST' || cashLike ? 'interest' : 'dividend';
      const income = { ...out(kind, amount, cashLike ? null : security), quantity: null };
      if (cashLike) return [income];
      return [income, { ...out('buy', -amount), id: `${id}:reinvest` }];
    }
    case 'INCOME': {
      const kind = text(t, 'INCOMETYPE');
      const type = kind === 'INTEREST' || cashLike ? 'interest' : 'dividend';
      return [{ ...out(type, total ?? 0, cashLike ? null : security), quantity: null }];
    }
    case 'INVEXPENSE':
    case 'MARGININTEREST':
      return [{ ...out('fee', -Math.abs(total ?? 0)), quantity: null }];
    case 'RETOFCAP':
      return [{ ...out('other', total ?? 0), quantity: null }];
    case 'TRANSFER': {
      if (!security || units === null) return [];
      const outgoing = text(t, 'TFERACTION') === 'OUT' || units < 0;
      return [out(outgoing ? 'transfer_out' : 'transfer_in', 0)];
    }
    case 'SPLIT': {
      const num = parseNumber(text(t, 'NUMERATOR'));
      const den = parseNumber(text(t, 'DENOMINATOR'));
      if (!security || !num || !den) return [];
      return [{ ...out('split', 0), quantity: num / den, price: null }];
    }
    case 'INVBANKTRAN': {
      const amount = minor(text(tran, 'TRNAMT'));
      if (amount === null) return [];
      const kind = text(tran, 'TRNTYPE');
      const type: ActivityType =
        kind === 'INT'
          ? 'interest'
          : kind === 'DIV'
            ? 'dividend'
            : kind === 'FEE' || kind === 'SRVCHG'
              ? 'fee'
              : amount >= 0
                ? 'deposit'
                : 'withdrawal';
      return [
        {
          id,
          date,
          type,
          security: null,
          quantity: null,
          price: null,
          amountMinor: amount,
          feesMinor: 0,
          description: memo.slice(0, 200),
        },
      ];
    }
    default:
      // JRNLFUND, JRNLSEC (between sub-accounts), CLOSUREOPT: nothing moves in or out.
      return [];
  }
}
