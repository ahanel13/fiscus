// SPDX-License-Identifier: AGPL-3.0-or-later

// Equity compensation (#149, investments walkthrough §4, I11): when a grant's shares vest, and
// what it's worth. A schedule vests evenly over `vestMonths` from `vestStart`, every month,
// quarter or year; nothing before the cliff, then what would have vested by then vests at once.
// A grant in whole shares vests in whole shares, the last vest taking what's left. Options (ISO,
// NSO) are worth their spread, the price less the strike, and nothing under water; restricted
// stock and ESPP shares are worth the price.

export type GrantType = 'rsu' | 'iso' | 'nso' | 'rsa' | 'espp';
export type VestFrequency = 'monthly' | 'quarterly' | 'yearly';

export interface VestSchedule {
  shares: number;
  vestStart: string;
  cliffMonths: number;
  vestMonths: number;
  frequency: VestFrequency;
}

export interface VestEvent {
  date: string;
  shares: number;
}

const STEP: Record<VestFrequency, number> = { monthly: 1, quarterly: 3, yearly: 12 };
const q = (n: number) => Math.round(n * 1e10) / 1e10;

/** `YYYY-MM-DD` plus months, the day kept, or the month's last day when it has none. */
export function addMonthsTo(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** Every vest, oldest first. */
export function vestEvents(s: VestSchedule): VestEvent[] {
  const step = STEP[s.frequency];
  const months = new Set<number>([s.vestMonths]);
  if (s.cliffMonths > 0) months.add(s.cliffMonths);
  for (let m = step; m < s.vestMonths; m += step) if (m >= s.cliffMonths) months.add(m);
  const whole = Number.isInteger(s.shares);
  const vestedBy = (m: number) => {
    const exact = (s.shares * m) / s.vestMonths;
    return whole ? Math.floor(exact + 1e-9) : q(exact);
  };
  const out: VestEvent[] = [];
  let before = 0;
  for (const m of [...months].sort((a, b) => a - b)) {
    const now = m === s.vestMonths ? s.shares : vestedBy(m);
    if (now > before) out.push({ date: addMonthsTo(s.vestStart, m), shares: q(now - before) });
    before = now;
  }
  return out;
}

/** What's vested on `day` (that day's vest included). */
export function vestedOn(events: readonly VestEvent[], day: string): number {
  return q(events.filter((e) => e.date <= day).reduce((s, e) => s + e.shares, 0));
}

/** What shares are worth, in minor units: an option's spread, never below zero. */
export function grantValueMinor(
  type: GrantType,
  shares: number,
  price: number | null,
  strike: number | null,
  minorPerUnit = 100,
): number | null {
  if (price === null) return null;
  const each = type === 'iso' || type === 'nso' ? Math.max(0, price - (strike ?? 0)) : price;
  return Math.round(shares * each * minorPerUnit);
}
