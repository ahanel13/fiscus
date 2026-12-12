// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { heldFor } from './investments.js';

describe('heldFor (#144)', () => {
  it('says how long, as a person would', () => {
    expect(heldFor('2026-03-05', '2026-03-05')).toBe('1 day');
    expect(heldFor('2026-03-05', '2026-03-31')).toBe('27 days');
    expect(heldFor('2026-03-05', '2026-12-12')).toBe('9 months');
    expect(heldFor('2024-01-01', '2026-04-01')).toBe('2.3 years');
  });
});
