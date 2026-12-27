// SPDX-License-Identifier: AGPL-3.0-or-later
import { accountOwners, accounts, type Executor, households } from '@fiscus/db';
import { householdRanges } from '@fiscus/ledger';
import { buckets, type netWorthReportQuerySchema, type NetWorthReport } from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { addDays } from '../common/dates.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';
import { resolveParams } from '../ranges/household-ranges.js';
import { moneyScope } from '../visibility/visibility-scope.js';

type Query = z.infer<typeof netWorthReportQuerySchema>;

/**
 * Net worth over time, account by account (#156, reports walkthrough §4): each account's balance at
 * the end of every period, for the page to add up by type and by owner. The same accounts, weights
 * and carried-forward balances as net worth everywhere else, visible to the caller only (R10).
 */
@Injectable()
export class NetWorthReportService {
  constructor(private readonly scope: HouseholdScope) {}

  async get(ctx: HouseholdContext, q: Query): Promise<NetWorthReport> {
    return this.scope.run(ctx, async (tx) => {
      const ranges = await householdRanges(tx, ctx.householdId);
      const [h] = await tx
        .select({ currency: households.baseCurrency })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const currency = h!.currency;
      const scoped = await moneyScope(tx, ctx, q.lens);
      const found = scoped.size
        ? await tx
            .select({
              id: accounts.id,
              name: accounts.name,
              type: accounts.type,
              currency: accounts.currency,
              first: sql<
                string | null
              >`(SELECT min(b.as_of)::text FROM balance_snapshots b WHERE b.account_id = ${accounts.id})`,
            })
            .from(accounts)
            .where(
              and(inArray(accounts.id, [...scoped.keys()]), eq(accounts.includeInNetWorth, true)),
            )
        : [];
      const counted = found.filter((a) => a.currency === currency);
      const unconverted = new Map<string, number>();
      for (const a of found) {
        if (a.currency !== currency)
          unconverted.set(a.currency, (unconverted.get(a.currency) ?? 0) + 1);
      }
      const firsts = counted.flatMap((a) => (a.first ? [a.first] : [])).sort();
      const resolved = resolveParams(q, ranges, firsts[0])!;
      const { from } = resolved.range;
      const periods = buckets(resolved.range, resolved.granularity, ranges.settings, ranges.today);
      const days = [addDays(from, -1), ...periods.map((p) => p.end)];
      const balances = await this.#balances(
        tx,
        counted.map((a) => ({ id: a.id, bps: scoped.get(a.id)!.weightBps })),
        days,
        ranges.settings.timeZone,
      );
      const owners = new Map<string, { memberId: string; shareBps: number }[]>();
      if (counted.length) {
        for (const o of await tx
          .select()
          .from(accountOwners)
          .where(
            inArray(
              accountOwners.accountId,
              counted.map((a) => a.id),
            ),
          )) {
          owners.set(o.accountId, [...(owners.get(o.accountId) ?? []), o]);
        }
      }
      return {
        currency,
        range: resolved.meta,
        periods,
        accounts: counted
          .map((a) => {
            const own = owners.get(a.id) ?? [];
            const values = days.map((_, i) => balances.get(`${a.id}:${i}`) ?? null);
            return {
              id: a.id,
              name: a.name,
              type: a.type,
              owner: own.length > 1 ? 'shared' : (own[0]?.memberId ?? null),
              yourShareBps: own.find((o) => o.memberId === ctx.memberId)?.shareBps ?? 0,
              // Its first balance came after the range began: a step up that isn't money made.
              addedOn: a.first !== null && a.first >= from ? a.first : null,
              beforeMinor: values[0]!,
              valuesMinor: values.slice(1),
            };
          })
          // Never in the range: nothing to show.
          .filter((a) => a.beforeMinor !== null || a.valuesMinor.some((v) => v !== null)),
        unconverted: [...unconverted].map(([c, n]) => ({ currency: c, accounts: n })),
      };
    });
  }

  /** Each account's weighted balance on each day, carried forward; none before its first. */
  async #balances(
    tx: Executor,
    of: { id: string; bps: number }[],
    days: string[],
    timeZone: string,
  ): Promise<Map<string, number>> {
    if (of.length === 0) return new Map();
    const { rows } = await tx.execute<{ id: string; i: number; amount: string }>(sql`
      SELECT w.account_id AS id, (d.n - 1)::int AS i,
             round(s.balance_minor::numeric * w.bps / 10000)::bigint::text AS amount
      FROM unnest(${sql.param(days)}::date[]) WITH ORDINALITY AS d(day, n)
      CROSS JOIN unnest(${sql.param(of.map((a) => a.id))}::uuid[],
                        ${sql.param(of.map((a) => a.bps))}::int[]) AS w(account_id, bps)
      JOIN accounts a ON a.id = w.account_id
      JOIN LATERAL (
        SELECT b.balance_minor FROM balance_snapshots b
        WHERE b.account_id = w.account_id AND b.as_of <= d.day
        ORDER BY b.as_of DESC LIMIT 1
      ) s ON true
      WHERE a.closed_at IS NULL OR d.day < (a.closed_at AT TIME ZONE ${timeZone})::date`);
    return new Map(rows.map((r) => [`${r.id}:${r.i}`, Number(r.amount)]));
  }
}
