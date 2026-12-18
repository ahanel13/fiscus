// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { zillowUrl } from './account-valuation.js';

describe('See it on Zillow (#152)', () => {
  it('opens Zillow’s search for the address, as its links write one', () => {
    expect(zillowUrl(' 123 Main St, Salt Lake City, UT 84101 ')).toBe(
      'https://www.zillow.com/homes/123-Main-St,-Salt-Lake-City,-UT-84101_rb/',
    );
    expect(zillowUrl('4 Elm Ct #2/B, Provo, UT')).toBe(
      'https://www.zillow.com/homes/4-Elm-Ct-%232-B,-Provo,-UT_rb/',
    );
  });
});
