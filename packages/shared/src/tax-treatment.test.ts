// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { guessTaxTreatment, taxGroupOf } from './tax-treatment.js';

describe('tax treatment (#169)', () => {
  it('guesses an investment account’s from its name, Roth before IRA', () => {
    expect(guessTaxTreatment('investment', 'Sam’s Roth IRA')).toBe('roth');
    expect(guessTaxTreatment('investment', 'Rollover IRA')).toBe('traditional');
    expect(guessTaxTreatment('investment', 'Alex’s 401(k)')).toBe('traditional');
    expect(guessTaxTreatment('investment', 'Work 403b')).toBe('traditional');
    expect(guessTaxTreatment('investment', 'Fidelity HSA')).toBe('hsa');
    expect(guessTaxTreatment('investment', 'Brokerage')).toBe('taxable');
    expect(guessTaxTreatment('investment', 'Individual', 'ira')).toBe('traditional');
    // "Iran fund" isn't an IRA.
    expect(guessTaxTreatment('investment', 'Iran fund')).toBe('taxable');
  });

  it('follows from the type for the rest', () => {
    expect(guessTaxTreatment('depository', 'Checking')).toBe('cash');
    expect(guessTaxTreatment('property', 'House')).toBe('property');
    expect(guessTaxTreatment('loan', 'Mortgage')).toBe('debt');
  });

  it('groups by when the tax is paid', () => {
    expect(taxGroupOf('traditional')).toBe('tax_deferred');
    expect(taxGroupOf('pension')).toBe('tax_deferred');
    expect(taxGroupOf('roth')).toBe('tax_free');
    expect(taxGroupOf('hsa')).toBe('tax_free');
    expect(taxGroupOf('taxable')).toBe('taxable');
  });
});
