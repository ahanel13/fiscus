// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';

// How an account is taxed (#169, ADR 0010 §2): set in its settings, used by allocation's "tax
// treatment" (#145, investments walkthrough §2) now and by the planning engine (M8) later. Until
// it's set, an investment account's is guessed from its name ("Roth IRA", "401(k)", "HSA"), and
// shown as a guess; other accounts follow from their type.

export const TAX_TREATMENTS = [
  'taxable',
  'traditional',
  'roth',
  'hsa',
  'pension',
  'cash',
  'property',
  'debt',
] as const;
export const taxTreatmentSchema = z.enum(TAX_TREATMENTS);
export type TaxTreatment = z.infer<typeof taxTreatmentSchema>;

export const TAX_TREATMENT_LABELS: Record<TaxTreatment, string> = {
  taxable: 'Taxable',
  traditional: 'Traditional (pre-tax): 401(k), 403(b), IRA',
  roth: 'Roth',
  hsa: 'HSA',
  pension: 'Pension or annuity',
  cash: 'Cash',
  property: 'Property',
  debt: 'Debt',
};

/** The three groups allocation shows (walkthrough §2): when the tax is paid, if ever. */
export type TaxGroup = 'taxable' | 'tax_deferred' | 'tax_free';
export const TAX_GROUP_LABELS: Record<TaxGroup, string> = {
  taxable: 'Taxable',
  tax_deferred: 'Tax-deferred',
  tax_free: 'Tax-free',
};
export const taxGroupOf = (t: TaxTreatment): TaxGroup =>
  t === 'traditional' || t === 'pension'
    ? 'tax_deferred'
    : t === 'roth' || t === 'hsa'
      ? 'tax_free'
      : 'taxable';

/**
 * An account's treatment from its type and name, when none is set. Roth before IRA ("Roth IRA"
 * is Roth); a 401(k), 403(b), 457, TSP, SEP or plain IRA is traditional; anything else
 * invested is taxable.
 */
export function guessTaxTreatment(
  type: string,
  name: string,
  subtype: string | null = null,
): TaxTreatment {
  if (type === 'property' || type === 'vehicle') return 'property';
  if (type === 'loan' || type === 'credit' || type === 'mortgage') return 'debt';
  if (type !== 'investment' && type !== 'crypto') return type === 'other' ? 'taxable' : 'cash';
  const text = `${name} ${subtype ?? ''}`.toLowerCase();
  if (/\broth\b/.test(text)) return 'roth';
  if (/\bhsa\b|health savings/.test(text)) return 'hsa';
  if (/pension|annuity/.test(text)) return 'pension';
  if (
    /401\s?\(?k\)?|403\s?\(?b\)?|\b457\b|\btsp\b|\bsep\b|\bira\b|rollover|traditional/.test(text)
  ) {
    return 'traditional';
  }
  return 'taxable';
}
