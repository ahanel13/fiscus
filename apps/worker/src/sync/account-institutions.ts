// SPDX-License-Identifier: AGPL-3.0-or-later
import { accounts, connections, type Executor, institutions } from '@fiscus/db';
import type { ProviderAccount } from '@fiscus/domain';
import { and, eq, sql } from 'drizzle-orm';

// The bank each account is at, when its connection isn't one bank (#613): a SimpleFIN token
// covers several, and names each account's. Kept on the account, so it shows "Fidelity", not
// "SimpleFIN Bridge"; the connection itself keeps the Bridge. Institutions are global reference
// data (a bank's name and site, nothing of the household's), one per provider's id.

/** Points each account the page names a bank for at it, making or renaming the bank. */
export async function linkAccountInstitutions(
  tx: Executor,
  connectionId: string,
  seen: readonly ProviderAccount[] | undefined,
): Promise<number> {
  const withBank = (seen ?? []).filter((a) => a.institution);
  if (withBank.length === 0) return 0;
  const [c] = await tx
    .select({ provider: connections.provider })
    .from(connections)
    .where(eq(connections.id, connectionId));
  if (!c) return 0;
  let changed = 0;
  const ids = new Map<string, string>();
  for (const a of withBank) {
    const bank = a.institution!;
    let id = ids.get(bank.id);
    if (!id) {
      const [row] = await tx
        .insert(institutions)
        .values({
          provider: c.provider,
          providerInstitutionId: bank.id,
          name: bank.name,
          url: bank.url ?? null,
        })
        .onConflictDoUpdate({
          target: [institutions.provider, institutions.providerInstitutionId],
          // A bank renamed, or with a site it didn't have: kept as the provider says now.
          set: {
            name: bank.name,
            url: sql`coalesce(${bank.url ?? null}, ${institutions.url})`,
            updatedAt: new Date(),
          },
          setWhere: sql`${institutions.name} IS DISTINCT FROM ${bank.name}
            OR (${bank.url ?? null}::text IS NOT NULL AND ${institutions.url} IS DISTINCT FROM ${bank.url ?? null})`,
        })
        .returning({ id: institutions.id });
      id =
        row?.id ??
        (
          await tx
            .select({ id: institutions.id })
            .from(institutions)
            .where(
              and(
                eq(institutions.provider, c.provider),
                eq(institutions.providerInstitutionId, bank.id),
              ),
            )
        )[0]!.id;
      ids.set(bank.id, id);
    }
    const updated = await tx
      .update(accounts)
      .set({ institutionId: id })
      .where(
        and(
          eq(accounts.connectionId, connectionId),
          eq(accounts.providerAccountId, a.providerAccountId),
          sql`${accounts.institutionId} IS DISTINCT FROM ${id}`,
        ),
      )
      .returning({ id: accounts.id });
    changed += updated.length;
  }
  return changed;
}
