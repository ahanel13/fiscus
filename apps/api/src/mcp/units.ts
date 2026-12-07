// SPDX-License-Identifier: AGPL-3.0-or-later
import { minorUnitExponent } from '@fiscus/shared';

// The MCP speaks in currency units, as Monarch's does (assistant walkthrough A1): `-229.78`, not
// `-22978`. The api works in minor units; these convert at the edge.

/** Fields a client has no use for: versions, permissions, image and logo ids. */
const DROP = new Set(['version', 'can', 'canEdit', 'canCreate', 'imageVersion', 'merchantLogoId']);

/**
 * A result in currency units: every `…Minor` number becomes the same name without `Minor`, in the
 * units of the nearest `currency` above it (else `currency`).
 */
export function inUnits(value: unknown, currency: string): unknown {
  if (Array.isArray(value)) return value.map((v) => inUnits(v, currency));
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  const obj = value as Record<string, unknown>;
  const here =
    typeof obj.currency === 'string' && /^[A-Z]{3}$/.test(obj.currency) ? obj.currency : currency;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(obj)) {
    if (DROP.has(key)) continue;
    if (key.endsWith('Minor') && key.length > 5) {
      out[key.slice(0, -5)] = typeof v === 'number' ? toUnits(v, here) : v;
    } else {
      out[key] = inUnits(v, here);
    }
  }
  return out;
}

export const toUnits = (minor: number, currency: string) =>
  minor / 10 ** minorUnitExponent(currency);

/** An amount a client gave, in units, as the api's minor units. */
export const toMinor = (units: number, currency: string) =>
  Math.round(units * 10 ** minorUnitExponent(currency));
