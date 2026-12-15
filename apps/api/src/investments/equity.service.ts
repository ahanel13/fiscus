// SPDX-License-Identifier: AGPL-3.0-or-later
import { equityGrants, type Executor, households } from '@fiscus/db';
import { addMonthsTo, grantValueMinor, vestEvents, vestedOn } from '@fiscus/domain';
import {
  type CreateGrant,
  type EquityGrant,
  type EquityOverview,
  minorUnitExponent,
  todayIn,
  type UpdateGrant,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { Problem, problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';

// Equity compensation (#149, investments walkthrough §4, I10, I11). Grants are entered by hand,
// each its holder's; row-level security shows the household only the shared ones, and lets only
// the holder change one. Vests come from the schedule, valued at today's price: the server's
// close for the ticker, or the price set by hand, whichever is set; with neither, not valued.

type Row = typeof equityGrants.$inferSelect;
const dec = (v: number) => String(Math.round(v * 1e10) / 1e10);
const num = (v: string | null) => (v === null ? null : Number(v));

@Injectable()
export class EquityService {
  constructor(private readonly scope: HouseholdScope) {}

  async overview(ctx: HouseholdContext): Promise<EquityOverview> {
    return this.scope.run(ctx, async (tx) => {
      const [h] = await tx
        .select({ currency: households.baseCurrency, timezone: households.timezone })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const today = todayIn(h!.timezone);
      const rows = await tx
        .select()
        .from(equityGrants)
        .where(isNull(equityGrants.deletedAt))
        .orderBy(asc(equityGrants.grantDate), asc(equityGrants.createdAt));
      const closes = await latestCloses(tx, rows);
      const until = addMonthsTo(today, 12);
      const grants: EquityGrant[] = [];
      const upcoming: EquityOverview['upcoming'] = [];
      let vestedMinor = 0;
      let unvestedMinor = 0;
      for (const r of rows) {
        const g = present(r, ctx, today, closes);
        grants.push(g);
        if (r.currency === h!.currency) {
          vestedMinor += g.vestedMinor ?? 0;
          unvestedMinor += g.unvestedMinor ?? 0;
        }
        const each = g.valuedAt ? Number(g.valuedAt.price) : null;
        for (const v of g.vests) {
          if (v.date <= today || v.date > until) continue;
          upcoming.push({
            grantId: r.id,
            company: r.company,
            date: v.date,
            shares: v.shares,
            valueMinor: grantValueMinor(
              r.type,
              Number(v.shares),
              each,
              num(r.strikePrice),
              10 ** minorUnitExponent(r.currency),
            ),
          });
        }
      }
      upcoming.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      return { currency: h!.currency, grants, vestedMinor, unvestedMinor, upcoming };
    });
  }

  /** A grant, the caller's own. Not viewers. */
  async create(ctx: HouseholdContext, input: CreateGrant): Promise<EquityGrant> {
    if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t add grants.');
    return this.scope.run(ctx, async (tx, activity) => {
      const [h] = await tx
        .select({ currency: households.baseCurrency, timezone: households.timezone })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const [row] = await tx
        .insert(equityGrants)
        .values({
          id: uuidv7(),
          householdId: ctx.householdId,
          memberId: ctx.memberId,
          // A new grant has every field the schedule needs: the schema says so.
          ...(columns(input) as Omit<
            typeof equityGrants.$inferInsert,
            'id' | 'householdId' | 'memberId' | 'currency'
          >),
          currency: h!.currency,
        })
        .returning();
      await activity.record({
        action: 'equity_grant.created',
        targetType: 'equity_grant',
        targetId: row!.id,
        metadata: { type: input.type, shared: input.shared },
      });
      return present(row!, ctx, todayIn(h!.timezone), await latestCloses(tx, [row!]));
    });
  }

  /** Changes to a grant: the holder's alone (row-level security says so too). */
  async update(ctx: HouseholdContext, id: string, input: UpdateGrant): Promise<EquityGrant> {
    return this.scope.run(ctx, async (tx, activity) => {
      const row = await this.#own(tx, ctx, id);
      const cliff = input.cliffMonths ?? row.cliffMonths;
      const months = input.vestMonths ?? row.vestMonths;
      if (cliff > months) {
        throw new Problem(422, 'cliff_too_long', 'The cliff can’t be longer than the vesting');
      }
      const [updated] = await tx
        .update(equityGrants)
        .set({ ...columns(input), updatedAt: new Date() })
        .where(eq(equityGrants.id, id))
        .returning();
      await activity.record({
        action: 'equity_grant.updated',
        targetType: 'equity_grant',
        targetId: id,
        metadata: { fields: Object.keys(input) },
      });
      const [h] = await tx
        .select({ timezone: households.timezone })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      return present(updated!, ctx, todayIn(h!.timezone), await latestCloses(tx, [updated!]));
    });
  }

  /** Removes a grant: kept as a tombstone (ADR 0013). */
  async remove(ctx: HouseholdContext, id: string): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      await this.#own(tx, ctx, id);
      await tx
        .update(equityGrants)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(eq(equityGrants.id, id));
      await activity.record({
        action: 'equity_grant.deleted',
        targetType: 'equity_grant',
        targetId: id,
      });
    });
  }

  async #own(tx: Executor, ctx: HouseholdContext, id: string): Promise<Row> {
    const [row] = await tx
      .select()
      .from(equityGrants)
      .where(and(eq(equityGrants.id, id), isNull(equityGrants.deletedAt)));
    if (!row) throw problems.notFound();
    if (row.memberId !== ctx.memberId) {
      throw problems.forbidden('Only its holder changes a grant.');
    }
    return row;
  }
}

/** A grant's columns from what was sent: decimals as numeric keeps them. */
function columns(input: Partial<CreateGrant>) {
  const out: Partial<typeof equityGrants.$inferInsert> = {};
  if (input.type !== undefined) out.type = input.type;
  if (input.company !== undefined) out.company = input.company;
  if (input.ticker !== undefined) out.ticker = input.ticker?.toUpperCase() ?? null;
  if (input.shares !== undefined) out.shares = dec(input.shares);
  if (input.grantDate !== undefined) out.grantDate = input.grantDate;
  if (input.strikePrice !== undefined) {
    out.strikePrice = input.strikePrice === null ? null : dec(input.strikePrice);
  }
  if (input.price !== undefined) out.price = input.price === null ? null : dec(input.price);
  if (input.vestStart !== undefined) out.vestStart = input.vestStart;
  if (input.cliffMonths !== undefined) out.cliffMonths = input.cliffMonths;
  if (input.vestMonths !== undefined) out.vestMonths = input.vestMonths;
  if (input.frequency !== undefined) out.frequency = input.frequency;
  if (input.shared !== undefined) out.shared = input.shared;
  return out;
}

/** The server's latest close for each ticker the grants have, quoted in their currency. */
async function latestCloses(
  tx: Executor,
  rows: readonly Row[],
): Promise<Map<string, { close: number; asOf: string }>> {
  const tickers = [...new Set(rows.flatMap((r) => (r.ticker ? [r.ticker.toUpperCase()] : [])))];
  if (tickers.length === 0) return new Map();
  const { rows: found } = await tx.execute<{ symbol: string; close: string; as_of: string }>(sql`
    SELECT DISTINCT ON (symbol) symbol, close::text, as_of::text FROM prices
    WHERE symbol = ANY (${sql.param(tickers)}::text[])
      AND (currency IS NULL OR upper(currency) = 'USD')
    ORDER BY symbol, as_of DESC`);
  return new Map(found.map((p) => [p.symbol, { close: Number(p.close), asOf: p.as_of }]));
}

function present(
  r: Row,
  ctx: HouseholdContext,
  today: string,
  closes: Map<string, { close: number; asOf: string }>,
): EquityGrant {
  const shares = Number(r.shares);
  const events = vestEvents({
    shares,
    vestStart: r.vestStart,
    cliffMonths: r.cliffMonths,
    vestMonths: r.vestMonths,
    frequency: r.frequency,
  });
  const vested = vestedOn(events, today);
  const unvested = Math.round((shares - vested) * 1e10) / 1e10;
  // A price set by hand wins; else the server's close for the ticker (USD only, for now).
  const close = r.ticker && r.currency === 'USD' ? closes.get(r.ticker.toUpperCase()) : undefined;
  const valuedAt =
    r.price !== null
      ? { price: dec(Number(r.price)), asOf: null }
      : close
        ? { price: dec(close.close), asOf: close.asOf }
        : null;
  const each = valuedAt ? Number(valuedAt.price) : null;
  const minor = 10 ** minorUnitExponent(r.currency);
  const strike = num(r.strikePrice);
  return {
    id: r.id,
    memberId: r.memberId,
    yours: r.memberId === ctx.memberId,
    type: r.type,
    company: r.company,
    ticker: r.ticker,
    shares: dec(shares),
    grantDate: r.grantDate,
    strikePrice: r.strikePrice === null ? null : dec(Number(r.strikePrice)),
    price: r.price === null ? null : dec(Number(r.price)),
    currency: r.currency,
    vestStart: r.vestStart,
    cliffMonths: r.cliffMonths,
    vestMonths: r.vestMonths,
    frequency: r.frequency,
    shared: r.shared,
    valuedAt,
    vestedShares: dec(vested),
    unvestedShares: dec(unvested),
    vestedMinor: grantValueMinor(r.type, vested, each, strike, minor),
    unvestedMinor: grantValueMinor(r.type, unvested, each, strike, minor),
    vests: events.map((e) => ({ date: e.date, shares: dec(e.shares) })),
  };
}
