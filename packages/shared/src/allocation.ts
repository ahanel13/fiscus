// SPDX-License-Identifier: AGPL-3.0-or-later
import { ASSET_CLASS_LABELS, type AssetClass } from './asset-classes.js';
import type { InvestmentsOverview } from './api/investments.js';
import { TAX_GROUP_LABELS, taxGroupOf } from './tax-treatment.js';

// What you own, grouped (#145, investments walkthrough §2, I9): by asset class, sector, account,
// tax treatment (#169) or owner, from what Investments shows. Holdings are counted at their value, a fund split by
// what's in it (I6). An account whose contents you can't see (shared as a balance only, or a
// bank that sends only a balance) counts its balance as "Not broken down" by class and sector.

export const ALLOCATION_DIMENSIONS = ['class', 'sector', 'account', 'tax', 'owner'] as const;
export type AllocationDimension = (typeof ALLOCATION_DIMENSIONS)[number];

export interface AllocationSlice {
  key: string;
  label: string;
  valueMinor: number;
  /** Its share of the whole, 0 to 1. */
  share: number;
}

export interface Allocation {
  slices: AllocationSlice[];
  totalMinor: number;
  /** Funds Fiscus doesn't know, counted as Other until their class is set (I6, I7). */
  unclassified: string[];
  /** Accounts whose contents aren't known, by name. */
  notBrokenDown: string[];
  /** Holdings with no price yet, left out. */
  unpriced: number;
}

export const NOT_BROKEN_DOWN = 'Not broken down';

/**
 * Groups the overview by `by`. `members` names owners; `you` is your member id, shown as
 * "Yours"; an account with more than one owner is "Ours".
 */
export function allocate(
  overview: InvestmentsOverview,
  by: AllocationDimension,
  members: ReadonlyMap<string, string>,
  you: string,
  /** Homes and land as real estate (#146): counted unless left out. */
  options: { realEstate?: boolean } = {},
): Allocation {
  const totals = new Map<string, { label: string; value: number }>();
  const add = (key: string, label: string, value: number) => {
    if (value === 0) return;
    const t = totals.get(key) ?? { label, value: 0 };
    t.value += value;
    totals.set(key, t);
  };
  const unclassified = new Set<string>();
  const notBrokenDown: string[] = [];
  let unpriced = 0;

  if (by === 'account' || by === 'owner' || by === 'tax') {
    for (const a of overview.accounts) {
      const value = a.balanceMinor ?? 0;
      if (by === 'account') add(a.id, a.name, value);
      else if (by === 'tax') {
        // Taxable, tax-deferred or tax-free, by how the account is taxed (#169).
        const group = taxGroupOf(a.taxTreatment);
        add(group, TAX_GROUP_LABELS[group], value);
      } else if (a.ownerIds.length === 1) {
        const id = a.ownerIds[0]!;
        add(id, id === you ? 'Yours' : `${members.get(id) ?? 'Someone'}’s`, value);
      } else add('ours', 'Ours', value);
    }
  } else {
    const held = new Set<string>();
    for (const h of overview.holdings) {
      const c = h.classification;
      if (c.source === 'unknown') unclassified.add(h.security.ticker ?? h.security.name);
      for (const p of h.positions) {
        held.add(p.accountId);
        if (p.valueMinor === null) {
          unpriced++;
          continue;
        }
        if (by === 'class') {
          for (const [cls, weight] of Object.entries(c.classes) as [AssetClass, number][]) {
            add(cls, ASSET_CLASS_LABELS[cls], Math.round(p.valueMinor * weight));
          }
        } else
          add(c.sector ? `sector:${c.sector}` : 'not_set', c.sector ?? 'Not set', p.valueMinor);
      }
    }
    for (const a of overview.accounts) {
      if (held.has(a.id) || !a.balanceMinor) continue;
      notBrokenDown.push(a.name);
      add('unknown', NOT_BROKEN_DOWN, a.balanceMinor);
    }
  }

  // Homes and land (#146): real estate by class and sector, each by account and owner. Not by
  // tax treatment: a home isn't an account taxed one way or another.
  if (options.realEstate !== false && by !== 'tax') {
    for (const r of overview.realEstate ?? []) {
      const value = r.balanceMinor ?? 0;
      if (value <= 0) continue;
      if (by === 'class') add('real_estate', ASSET_CLASS_LABELS.real_estate, value);
      else if (by === 'sector') add('sector:Real estate', 'Real estate', value);
      else if (by === 'account') add(r.id, r.name, value);
      else if (r.ownerIds.length === 1) {
        const id = r.ownerIds[0]!;
        add(id, id === you ? 'Yours' : `${members.get(id) ?? 'Someone'}’s`, value);
      } else add('ours', 'Ours', value);
    }
  }

  const totalMinor = [...totals.values()].reduce((s, t) => s + t.value, 0);
  const slices = [...totals]
    .map(([key, t]) => ({
      key,
      label: t.label,
      valueMinor: t.value,
      share: totalMinor > 0 ? t.value / totalMinor : 0,
    }))
    .sort((a, b) => b.valueMinor - a.valueMinor);
  return { slices, totalMinor, unclassified: [...unclassified], notBrokenDown, unpriced };
}
