// SPDX-License-Identifier: AGPL-3.0-or-later
import { preferenceKeySchema } from '@fiscus/shared';
import { describe, expect, it } from 'vitest';
import { DISMISSED, REAL_ESTATE } from './investments-allocation.js';
import { BENCHMARK_PREF } from './investments.js';

// Preferences are saved under keys the server checks: a key it refuses is never saved, and the
// choice silently goes back to its default (#146: dots in these keys did that).
describe('preference keys', () => {
  it('are ones the server keeps', () => {
    for (const key of [DISMISSED, REAL_ESTATE, BENCHMARK_PREF]) {
      expect(preferenceKeySchema.safeParse(key).success, key).toBe(true);
    }
  });
});
