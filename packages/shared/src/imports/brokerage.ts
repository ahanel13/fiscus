// SPDX-License-Identifier: AGPL-3.0-or-later
import type { SecurityType } from '../api/investments.js';

// A brokerage's statement, whatever file it came from (#142, investments walkthrough §6): an OFX
// or QFX investment statement, Fidelity's Positions and Activity CSVs, or Vanguard's CSV. Each
// parser reads its file into this one shape, in the browser, as the bank imports do; importing
// it into an account entered by hand is the api's. The full account number never leaves the
// parser: an account carries its last 4 digits and a key unique within the file.
//
// Amounts are minor units, signed as the cash in the account moved: a buy is negative, a
// dividend positive. Quantities are shares, positive; the type says which way they moved.
// Money market funds that are the account's cash (Fidelity's core position, Vanguard's
// settlement fund) are cash, not a security: their sweeps in and out are left out, as moving
// cash to cash, and a dividend on them is interest.

export interface StatementSecurity {
  ticker: string | null;
  /** CUSIP or another id, when the file has one: tells securities with no ticker apart. */
  cusip: string | null;
  name: string;
  type: SecurityType;
}

export interface StatementPosition {
  security: StatementSecurity;
  quantity: number;
  /** The price it was valued at, per share, as written. */
  price: number | null;
  valueMinor: number | null;
  /** What all of it cost, when the brokerage says. */
  costBasisMinor: number | null;
}

export const ACTIVITY_TYPES = [
  'buy',
  'sell',
  'dividend',
  'interest',
  'fee',
  'deposit',
  'withdrawal',
  'transfer_in',
  'transfer_out',
  'split',
  'other',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export interface StatementActivity {
  /** Unique within the account and stable across downloads: the import skips it a second time. */
  id: string;
  date: string;
  type: ActivityType;
  /** Null for cash: a deposit, interest on cash, a fee on the account. */
  security: StatementSecurity | null;
  /** Shares in or out, positive; for a split, its ratio (2 for 2-for-1). */
  quantity: number | null;
  price: number | null;
  /** Its effect on the account's cash, signed. */
  amountMinor: number;
  /** Commissions and fees, included in `amountMinor`. */
  feesMinor: number;
  description: string;
}

export interface StatementAccount {
  /** Unique within the file, never the account number: "fidelity-1234". */
  key: string;
  /** The last 4 digits of the account number, when it has 4. */
  mask: string | null;
  /** The brokerage's name for it, when the file has one ("Individual", "ROTH IRA"). */
  name: string | null;
  currency: string;
  /** What it held, on `asOf`; null when the file has only activity. */
  positions: StatementPosition[] | null;
  /** Its uninvested cash on `asOf`, money market core position included. */
  cashMinor: number | null;
  asOf: string | null;
  /** Oldest first. */
  activity: StatementActivity[];
}

export type StatementFormat = 'ofx' | 'fidelity_positions' | 'fidelity_activity' | 'vanguard';

export interface BrokerageStatement {
  format: StatementFormat;
  accounts: StatementAccount[];
  /** Rows passed over, by line: what wasn't understood, never the data in them. */
  problems: { line: number; message: string }[];
}

/** Money market funds brokerages use as an account's cash. */
const CASH_TICKERS = new Set([
  'SPAXX',
  'FDRXX',
  'FZFXX',
  'SPRXX',
  'FCASH',
  'CORE',
  'VMFXX',
  'VMMXX',
  'VUSXX',
  'SWVXX',
  'SNVXX',
  'SNSXX',
  'TTTXX',
]);

/** A brokerage's cash: a core or settlement money market fund ("SPAXX**" as Fidelity marks it). */
export function isCashLike(ticker: string | null, name = ''): boolean {
  const t = (ticker ?? '').replace(/\*+$/, '').trim().toUpperCase();
  return CASH_TICKERS.has(t) || /HELD IN MONEY MARKET|^CASH$|CORE ACCOUNT/i.test(name);
}

/** "SPAXX**" → "SPAXX"; "" → null. */
export function cleanTicker(raw: string | null | undefined): string | null {
  const t = (raw ?? '').replace(/\*+$/, '').trim().toUpperCase();
  return t && /^[A-Z0-9.\-/^]{1,20}$/.test(t) ? t : null;
}

export const lastFour = (id: string): string | null => {
  const digits = id.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
};

/**
 * A stable id for a row with none of its own (CSV): its fields, hashed, and how many identical
 * rows came before it, so two identical buys on one day stay two. FNV-1a, 64 bits as hex: an
 * id, not a secret.
 */
export function rowId(
  prefix: string,
  fields: readonly (string | number | null)[],
  seen: Map<string, number>,
): string {
  const text = fields.map((f) => (f === null ? '' : String(f))).join('\u0001');
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  const base = `${prefix}:${h.toString(16).padStart(16, '0')}`;
  const n = (seen.get(base) ?? 0) + 1;
  seen.set(base, n);
  return n === 1 ? base : `${base}:${n}`;
}

/** A number as a brokerage writes it: "1,234.5", "$12.30", "(4.00)", "-", "" → null. */
export function parseNumber(raw: string | null | undefined): number | null {
  let s = (raw ?? '').trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$,\s\u00a0]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('-') || s.startsWith('−')) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? (negative ? -n : n) : null;
}

/** An amount to minor units, rounded to the currency's: 2 decimals for USD. */
export function toMinor(n: number | null, exponent = 2): number | null {
  return n === null ? null : Math.round(n * 10 ** exponent);
}

/** "12/14/2026", "2026-12-14", "12/14/26" → "2026-12-14"; anything else → null. */
export function parseUsDate(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(s);
    if (!m) return null;
    [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y < 100) y += 2000;
  }
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}
