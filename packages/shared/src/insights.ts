// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';
import { type AssetClass, assetClassSchema } from './asset-classes.js';
import type { InvestmentsOverview } from './api/investments.js';

// Diversification insights (#148, investments walkthrough §2, I8): what stands out about what you
// hold, in words, never advice. "Northwind is 31% of what you hold", never "sell Northwind". Each
// can be dismissed and stays away until it changes: its signature is the share rounded to 5
// points, so a dismissed 31% comes back at 36%, not at 32%.

export interface Insight {
  /** Stable for the thing it's about: a security, or the portfolio. */
  id: string;
  kind: 'single_stock' | 'concentration' | 'cash';
  text: string;
  /** What it said, coarsely: dismissed with one signature, it's shown again at another. */
  signature: string;
}

/** Past these, a holding or cash stands out (walkthrough §2). */
export const INSIGHT_THRESHOLDS = {
  /** One company's stock, of what you hold. */
  singleStock: 0.1,
  /** The top 5 holdings together. */
  concentration: 0.6,
  /** Cash, of what's in investment accounts. */
  cash: 0.1,
} as const;

const pct = (share: number) => `${Math.round(share * 100)}%`;
const bucket = (share: number) => String(Math.floor((share * 100) / 5) * 5);

/** What stands out in what you can see, most notable first. */
export function diversificationInsights(overview: InvestmentsOverview): Insight[] {
  const priced = overview.holdings.filter((h) => (h.valueMinor ?? 0) > 0);
  const total = priced.reduce((s, h) => s + h.valueMinor!, 0);
  if (total <= 0) return [];
  const out: Insight[] = [];
  const invested = priced.filter((h) => h.security.type !== 'cash');

  for (const h of invested) {
    if (h.security.type !== 'stock') continue;
    const share = h.valueMinor! / total;
    if (share < INSIGHT_THRESHOLDS.singleStock) continue;
    const name = h.security.ticker ?? h.security.name;
    out.push({
      id: `single_stock:${h.security.ticker ?? h.security.id}`,
      kind: 'single_stock',
      text: `${name} is ${pct(share)} of what you hold.`,
      signature: bucket(share),
    });
  }

  if (invested.length > 5) {
    const top = [...invested].sort((a, b) => b.valueMinor! - a.valueMinor!).slice(0, 5);
    const share = top.reduce((s, h) => s + h.valueMinor!, 0) / total;
    if (share >= INSIGHT_THRESHOLDS.concentration) {
      out.push({
        id: 'concentration',
        kind: 'concentration',
        text: `Your 5 largest holdings are ${pct(share)} of what you hold.`,
        signature: bucket(share),
      });
    }
  }

  const cash = priced
    .filter((h) => h.security.type === 'cash')
    .reduce((s, h) => s + h.valueMinor!, 0);
  if (cash / total >= INSIGHT_THRESHOLDS.cash) {
    out.push({
      id: 'cash',
      kind: 'cash',
      text: `Cash is ${pct(cash / total)} of what’s in your investment accounts.`,
      signature: bucket(cash / total),
    });
  }
  return out;
}

/** Insights not dismissed, or dismissed when they said something else. */
export function shownInsights(
  insights: readonly Insight[],
  dismissed: Readonly<Record<string, string>>,
): Insight[] {
  return insights.filter((i) => dismissed[i.id] !== i.signature);
}

/**
 * PUT …/investments/target (#148, I7): the mix of asset classes the household aims for, in whole
 * percent adding up to 100; null clears it.
 */
export const allocationTargetSchema = z.strictObject({
  target: z
    .partialRecord(assetClassSchema, z.number().int().min(0).max(100))
    .refine((t) => Object.values(t).reduce((s, v) => s + (v ?? 0), 0) === 100, 'Adds up to 100%')
    .nullable(),
});
export type AllocationTarget = Partial<Record<AssetClass, number>>;
