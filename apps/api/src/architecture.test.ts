// SPDX-License-Identifier: AGPL-3.0-or-later
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));

/**
 * Files allowed to use the database handle directly. Everything else reaches the database through
 * HouseholdScope, so every household query carries the household context that row-level security
 * enforces (#18/#19). Adding a file here needs a reason in the comment.
 */
const DIRECT_DB_ALLOWED: Record<string, string> = {
  'database/database.module.ts': 'provides the handle',
  'crypto/crypto.module.ts': 'wires the key store; keys are household-checked by FieldCrypto',
  'health/health.controller.ts': 'readiness ping only',
  'connections/institutions.controller.ts': 'banks’ logos: instance-level reference data (#423)',
  'connections/merchant-logos.controller.ts':
    'merchants’ logos: instance-level reference data (#423)',
  'households/household-scope.ts': 'the gate itself',
  'households/household-access.ts': 'user-level membership lookups across households',
  'mcp/mcp.controller.ts':
    'an access token is resolved before there’s a member context: a definer function only (#26)',
  'households/invite-tokens.service.ts':
    'token lookup before membership exists (definer function in #19)',
  'auth/session.service.ts': 'users and sessions are instance-level, not household data',
  'auth/auth.service.ts': 'users and reset tokens are instance-level',
  'auth/setup.service.ts': 'first-run setup is instance-level',
  'auth/server-invites.service.ts':
    'server invites (ADM-08) are instance-level, before any household',
  'admin/admin-households.service.ts':
    'the admin is in no household: definer functions only (ADM-03/04, #268)',
  'admin/instance-settings.service.ts':
    'instance settings are instance-level; writes through a definer function (#400)',
  'webhooks/plaid-webhook.service.ts':
    'a webhook has no member, so no household context: definer functions only (#84)',
  'audit/audit.service.ts': 'moves into the household transaction with #263',
};

const DIRECT_DB = /@Inject\(DB\)|\bDbHandle\b/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'testing' ? [] : sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('architecture', () => {
  it('only allow-listed files touch the database directly', () => {
    const offenders = sources(SRC)
      .map((path) => relative(SRC, path))
      .filter((rel) => !(rel in DIRECT_DB_ALLOWED))
      .filter((rel) => DIRECT_DB.test(readFileSync(join(SRC, rel), 'utf8')));
    expect(offenders, 'Use HouseholdScope.run(ctx, tx => …) instead of the raw DB handle').toEqual(
      [],
    );
  });

  // System context works only for the worker's database role (migration 0029), so the database
  // would ignore it from the api anyway. This keeps code from relying on it (#271, #376).
  it('never asks for system context', () => {
    const offenders = sources(SRC)
      .map((path) => relative(SRC, path))
      .filter((rel) =>
        /\bsystemContext\b|\bsystem:\s*true\b|app\.system/.test(
          readFileSync(join(SRC, rel), 'utf8'),
        ),
      );
    expect(
      offenders,
      'Use a SECURITY DEFINER function that checks its context instead (see migration 0028)',
    ).toEqual([]);
  });

  // fiscus_maintenance bypasses row-level security; only the worker's login may become it, for
  // moving out (migration 0122, #253). The api's login can't, and its code never tries.
  it('never becomes fiscus_maintenance', () => {
    const offenders = sources(SRC)
      .map((path) => relative(SRC, path))
      .filter((rel) =>
        /\bstartMaintenance\b|\brunMaintenanceJob\b|fiscus_maintenance|SET\s+(LOCAL\s+)?ROLE/i.test(
          readFileSync(join(SRC, rel), 'utf8'),
        ),
      );
    expect(offenders.filter((rel) => rel !== 'architecture.test.ts')).toEqual([]);
  });

  it('keeps the allow-list honest (no stale entries)', () => {
    const files = new Set(sources(SRC).map((path) => relative(SRC, path)));
    expect(Object.keys(DIRECT_DB_ALLOWED).filter((rel) => !files.has(rel))).toEqual([]);
  });
});
