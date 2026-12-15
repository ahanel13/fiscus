// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  accounts,
  type Executor,
  holdings,
  households,
  investmentTransactions,
  lots,
  securities,
} from '@fiscus/db';
import { type LotTransaction, performance, replayLots } from '@fiscus/domain';
import {
  accessLevels,
  householdRanges,
  performanceInputs,
  revalueHoldingAccounts,
} from '@fiscus/ledger';
import {
  classify,
  type CreateInvestmentTransaction,
  type Holding,
  type InvestmentPerformance,
  type InvestmentPerformanceQuery,
  type InvestmentsOverview,
  type InvestmentTransaction,
  type Lens,
  minorUnitExponent,
  type Security,
  type SetClassification,
  todayIn,
  type UpdateHoldings,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { AccountsService } from '../accounts/accounts.service.js';
import { addDays, daysBetween } from '../common/dates.js';
import { Problem, problems } from '../common/problem.js';
import { resolveParams } from '../ranges/household-ranges.js';
import { moneyScope } from '../visibility/visibility-scope.js';
import type { HouseholdContext } from '../households/household-context.js';
import { type HouseholdActivity, HouseholdScope } from '../households/household-scope.js';

// Investments, step 1 (#87, #142, investments walkthrough §1, I1, I4, I5, I9). What you can see:
// every investment account under the lens, each with its balance; what's in the ones you see in
// full or view-only, merged by security across accounts (I1). Row-level security keeps a
// balance-only account's holdings out. Trades are entered by hand on accounts with no bank
// connection; their holdings and lots are worked out from them, first in, first out (I5).

const INVESTMENT_TYPES = new Set(['investment', 'crypto']);
/** What Update holdings did, or with a dry run, would do. */
export interface HoldingsUpdate {
  dryRun: boolean;
  date: string;
  transfers: number;
  /** Each security whose shares changed, from what it held that day to what it holds now. */
  changes: {
    securityId: string;
    ticker: string | null;
    name: string;
    from: string;
    to: string;
  }[];
}

/** Carries a dry run's result out of the transaction that's then rolled back. */
class DryRun extends Error {
  constructor(readonly result: HoldingsUpdate) {
    super('dry run');
  }
}

/** What Update holdings' transfers say: each marks what the account held that day. */
const HOLDINGS_UPDATED = 'Holdings updated';
const TRADE_TYPES = new Set(['buy', 'sell', 'split', 'transfer_in', 'transfer_out']);
const OUT_TYPES = new Set(['sell', 'transfer_out']);

type SecurityRow = typeof securities.$inferSelect;
const security = (s: SecurityRow): Security => ({
  id: s.id,
  ticker: s.ticker,
  name: s.name,
  type: s.type,
  currency: s.currency,
});
const num = (v: string | null) => (v === null ? null : Number(v));
/** A decimal string as numeric(28,10) would keep it, without trailing zeros. */
const dec = (n: number) => String(Math.round(n * 1e10) / 1e10);
const valueOf = (quantity: number, price: number | null, currency: string) =>
  price === null ? null : Math.round(quantity * price * 10 ** minorUnitExponent(currency));

@Injectable()
export class InvestmentsService {
  constructor(
    private readonly scope: HouseholdScope,
    private readonly accountsService: AccountsService,
  ) {}

  async overview(ctx: HouseholdContext, lens: Lens): Promise<InvestmentsOverview> {
    const visible = (await this.accountsService.list(ctx, lens, 'open')).filter((a) =>
      INVESTMENT_TYPES.has(a.type),
    );
    return this.scope.run(ctx, async (tx) => {
      const [h] = await tx
        .select({ currency: households.baseCurrency })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const ids = visible.map((a) => a.id);
      const rows = ids.length
        ? await tx
            .select({ holding: holdings, security: securities })
            .from(holdings)
            .innerJoin(securities, eq(securities.id, holdings.securityId))
            .where(inArray(holdings.accountId, ids))
        : [];
      const names = new Map(visible.map((a) => [a.id, a.name]));
      // The server's latest close for each ticker held here (#143), by the currency it's quoted
      // in: a close in another currency than the security's isn't its price (#586).
      const symbols = [
        ...new Set(
          rows.flatMap((r) => (r.security.ticker ? [r.security.ticker.toUpperCase()] : [])),
        ),
      ];
      const latest = new Map(
        symbols.length
          ? (
              await tx.execute<{ symbol: string; currency: string; close: string; as_of: string }>(
                sql`SELECT DISTINCT ON (symbol, coalesce(upper(currency), ''))
                      symbol, coalesce(upper(currency), '') AS currency, close::text, as_of::text
                    FROM prices
                    WHERE symbol = ANY (${sql`ARRAY[${sql.join(
                      symbols.map((x) => sql`${x}`),
                      sql`, `,
                    )}]::text[]`})
                    ORDER BY symbol, coalesce(upper(currency), ''), as_of DESC`,
              )
            ).rows.map((p) => [
              closeKey(p.symbol, p.currency),
              { price: Number(p.close), asOf: p.as_of },
            ])
          : [],
      );
      const merged = new Map<string, Holding>();
      for (const { holding, security: s } of rows) {
        const quantity = Number(holding.quantity);
        if (quantity === 0) continue;
        // One row per security across accounts (I1): the same ticker is the same security.
        const key = s.ticker ? `t:${s.ticker.toUpperCase()}` : `s:${s.id}`;
        const chosen = priceFor(s, holding, latest);
        const price = chosen.price;
        const value = valueOf(quantity, price, s.currency);
        const m = merged.get(key) ?? {
          security: security(s),
          quantity: '0',
          price: null,
          priceAsOf: null,
          priceSource: null,
          valueMinor: 0,
          costBasisMinor: 0,
          gainMinor: null,
          positions: [],
          classification: classify(s),
        };
        m.positions.push({
          accountId: holding.accountId,
          accountName: names.get(holding.accountId) ?? '',
          quantity: dec(quantity),
          costBasisMinor: holding.costBasisMinor,
          valueMinor: value,
          source: holding.source,
        });
        m.quantity = dec(Number(m.quantity) + quantity);
        // The newest price among its accounts values the whole.
        if (
          price !== null &&
          (m.priceAsOf === null ||
            chosen.source === 'manual' ||
            (m.priceSource !== 'manual' && (chosen.asOf ?? '') > m.priceAsOf))
        ) {
          m.price = dec(price);
          m.priceAsOf = chosen.asOf;
          m.priceSource = chosen.source;
        }
        m.costBasisMinor =
          m.costBasisMinor === null || holding.costBasisMinor === null
            ? null
            : m.costBasisMinor + holding.costBasisMinor;
        merged.set(key, m);
      }
      const list = [...merged.values()].map((m) => {
        const valueMinor = valueOf(Number(m.quantity), num(m.price), m.security.currency);
        return {
          ...m,
          valueMinor,
          gainMinor:
            valueMinor === null || m.costBasisMinor === null ? null : valueMinor - m.costBasisMinor,
        };
      });
      list.sort((a, b) => (b.valueMinor ?? 0) - (a.valueMinor ?? 0));
      const levels = await accessLevels(tx);
      const [conn] = ids.length
        ? [
            new Map(
              (
                await tx
                  .select({ id: accounts.id, connectionId: accounts.connectionId })
                  .from(accounts)
                  .where(inArray(accounts.id, ids))
              ).map((a) => [a.id, a.connectionId]),
            ),
          ]
        : [new Map<string, string | null>()];
      return {
        currency: h!.currency,
        totalMinor: visible.reduce((s, a) => s + (a.balance?.amountMinor ?? 0), 0),
        accounts: visible.map((a) => ({
          id: a.id,
          name: a.name,
          balanceMinor: a.balance?.amountMinor ?? null,
          detail: a.yourAccess !== 'balance_only',
          manual: !conn.get(a.id),
          yours: levels.get(a.id) === 'owner',
          ownerIds: a.owners.map((o) => o.memberId),
        })),
        holdings: list,
      };
    });
  }

  /**
   * How the investment accounts in view did over a range (#144, walkthrough §1, I2, I3), or one
   * of them: the change split into what was put in and what the market did, and the time- and
   * money-weighted returns. Only accounts valued from the holdings entered in them count: with
   * just a balance, what was put in isn't known, so it's left out rather than guessed. So is an
   * account shared as a balance only (I9).
   */
  async performance(
    ctx: HouseholdContext,
    query: InvestmentPerformanceQuery,
  ): Promise<InvestmentPerformance> {
    const visible = (await this.accountsService.list(ctx, query.lens, 'open')).filter(
      (a) => INVESTMENT_TYPES.has(a.type) && (!query.accountId || a.id === query.accountId),
    );
    if (query.accountId && visible.length === 0) throw problems.notFound();
    return this.scope.run(ctx, async (tx) => {
      const [h] = await tx
        .select({ currency: households.baseCurrency })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const currency = h!.currency;
      const scoped = await moneyScope(tx, ctx, query.lens);
      const leftOut = { balanceOnly: 0, otherCurrency: 0, noHoldings: 0 };
      const counted: { id: string; weightBps: number }[] = [];
      for (const a of visible) {
        if (a.yourAccess === 'balance_only') leftOut.balanceOnly++;
        else if (a.currency !== currency) leftOut.otherCurrency++;
        else counted.push({ id: a.id, weightBps: scoped.get(a.id)?.weightBps ?? 10000 });
      }
      const ranges = await householdRanges(tx, ctx.householdId);
      const ids = counted.map((c) => c.id);
      // All time starts at the first trade: what came before isn't counted.
      const earliest =
        query.range === 'all_time' && ids.length
          ? ((
              await tx.execute<{ d: string | null }>(
                sql`SELECT min(date)::text AS d FROM investment_transactions
                    WHERE account_id = ANY (${sql.param(ids)}::uuid[])`,
              )
            ).rows[0]?.d ?? undefined)
          : undefined;
      const resolved = resolveParams(query, ranges, earliest);
      const to = resolved?.range.to ?? query.to ?? ranges.today;
      const from = resolved?.range.from ?? query.from ?? addDays(to, -364);
      if (daysBetween(from, to) > 3660) {
        throw new Problem(422, 'window_too_long', 'Choose a period of 10 years or less');
      }
      const inputs = await performanceInputs(tx, counted, from, to, ranges.today);
      leftOut.noHoldings = counted.length - inputs.counted.length;
      // Measured from the first day anything was held, when the range starts before it: there's
      // nothing to measure before, and a return is over the time it was held.
      const measuredFrom =
        inputs.firstHeld !== null && inputs.firstHeld > from && inputs.firstHeld <= to
          ? inputs.firstHeld
          : from;
      const result = performance(inputs.values, inputs.flows, measuredFrom, to);
      return {
        currency,
        ...result,
        incomeMinor: inputs.incomeMinor,
        measuredFrom,
        range: resolved?.meta ?? { from, to, periodEnd: to, partial: false },
        leftOut,
      };
    });
  }

  /** An account's investment transactions, newest first. */
  async transactions(ctx: HouseholdContext, accountId: string): Promise<InvestmentTransaction[]> {
    return this.scope.run(ctx, async (tx) => {
      const level = (await accessLevels(tx)).get(accountId);
      if (!level || level === 'balance_only') throw problems.notFound();
      const rows = await tx
        .select({ t: investmentTransactions, s: securities })
        .from(investmentTransactions)
        .leftJoin(securities, eq(securities.id, investmentTransactions.securityId))
        .where(eq(investmentTransactions.accountId, accountId))
        .orderBy(desc(investmentTransactions.date), desc(investmentTransactions.createdAt))
        .limit(1000);
      return rows.map(({ t, s }) => toApi(t, s));
    });
  }

  /** A trade entered by hand (owners, on an account with no bank connection). */
  async add(
    ctx: HouseholdContext,
    accountId: string,
    input: CreateInvestmentTransaction,
  ): Promise<InvestmentTransaction> {
    return this.scope.run(ctx, async (tx, activity) => {
      const account = await this.#ownManual(tx, accountId);
      let sec: SecurityRow | null = null;
      if (input.securityId) {
        const [found] = await tx
          .select()
          .from(securities)
          .where(eq(securities.id, input.securityId));
        if (!found) throw problems.notFound();
        sec = found;
      } else if (input.security) {
        sec = await this.#securityFor(tx, ctx, input.security, account.currency);
      }
      const quantity =
        input.quantity === undefined
          ? null
          : input.type === 'split'
            ? input.quantity
            : OUT_TYPES.has(input.type)
              ? -input.quantity
              : input.quantity;
      const minor = 10 ** minorUnitExponent(sec?.currency ?? account.currency);
      const amountMinor =
        input.amountMinor ??
        (input.type === 'buy' && input.quantity !== undefined && input.price !== undefined
          ? -(Math.round(input.quantity * input.price * minor) + input.feesMinor)
          : input.type === 'sell' && input.quantity !== undefined && input.price !== undefined
            ? Math.round(input.quantity * input.price * minor) - input.feesMinor
            : 0);
      const [row] = await tx
        .insert(investmentTransactions)
        .values({
          id: uuidv7(),
          householdId: ctx.householdId,
          accountId,
          securityId: sec?.id ?? null,
          date: input.date,
          type: input.type,
          quantity: quantity === null ? null : dec(quantity),
          price: input.price === undefined ? null : dec(input.price),
          amountMinor,
          feesMinor: input.feesMinor,
          description: input.description ?? null,
          source: 'manual',
          createdByMemberId: ctx.memberId,
        })
        .returning();
      if (sec && TRADE_TYPES.has(input.type)) {
        await this.#replay(tx, ctx, accountId, sec);
        await this.#revalue(tx, ctx, [accountId]);
      }
      await record(activity, 'investment_transaction.created', row!.id, accountId, {
        type: input.type,
      });
      return toApi(row!, sec);
    });
  }

  async remove(ctx: HouseholdContext, accountId: string, id: string): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      await this.#ownManual(tx, accountId);
      const [row] = await tx
        .delete(investmentTransactions)
        .where(
          and(eq(investmentTransactions.id, id), eq(investmentTransactions.accountId, accountId)),
        )
        .returning();
      if (!row) throw problems.notFound();
      if (row.securityId) {
        const [sec] = await tx.select().from(securities).where(eq(securities.id, row.securityId));
        if (sec) await this.#replay(tx, ctx, accountId, sec);
        await this.#revalue(tx, ctx, [accountId]);
      }
      await record(activity, 'investment_transaction.deleted', id, accountId, { type: row.type });
    });
  }

  /**
   * What an account entered by hand holds on a day (today by default), as copied from the
   * brokerage: each difference from what it has is recorded as a transfer in or out that day, and
   * cash at face value. Securities left out are unchanged. Returns how many transfers it made.
   */
  async updateHoldings(
    ctx: HouseholdContext,
    accountId: string,
    input: UpdateHoldings,
    dryRun = false,
  ): Promise<HoldingsUpdate> {
    try {
      return await this.scope.run(ctx, async (tx, activity) => {
        const result = await this.#updateHoldings(tx, activity, ctx, accountId, input);
        // A dry run does it all, then takes it back: what it says is what it would do.
        if (dryRun) throw new DryRun(result);
        return result;
      });
    } catch (e) {
      if (e instanceof DryRun) return { ...e.result, dryRun: true };
      throw e;
    }
  }

  async #updateHoldings(
    tx: Executor,
    activity: HouseholdActivity,
    ctx: HouseholdContext,
    accountId: string,
    input: UpdateHoldings,
  ): Promise<HoldingsUpdate> {
    {
      const account = await this.#ownManual(tx, accountId);
      const [h] = await tx
        .select({ timezone: households.timezone })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      const today = todayIn(h!.timezone);
      const date = input.date ?? today;
      if (date > today) {
        throw new Problem(422, 'future_date', 'Holdings can’t be set for a future date');
      }
      const targets: { sec: SecurityRow; quantity: number }[] = [];
      let priced = false;
      for (const p of input.positions) {
        let sec: SecurityRow;
        if (p.securityId) {
          const [found] = await tx.select().from(securities).where(eq(securities.id, p.securityId));
          if (!found) throw problems.notFound();
          sec = found;
        } else {
          sec = await this.#securityFor(tx, ctx, p.security!, account.currency);
        }
        if (p.price !== undefined) {
          await tx
            .update(securities)
            .set({ manualPrice: dec(p.price), manualPriceAsOf: date })
            .where(eq(securities.id, sec.id));
          sec = { ...sec, manualPrice: dec(p.price), manualPriceAsOf: date };
          priced = true;
        }
        targets.push({ sec, quantity: p.quantity });
      }
      if (input.cashMinor !== undefined) {
        targets.push({
          sec: await this.#cashFor(tx, ctx, account.currency),
          quantity: input.cashMinor / 10 ** minorUnitExponent(account.currency),
        });
      }
      const ids = targets.map((t) => t.sec.id);
      if (new Set(ids).size !== ids.length) {
        throw new Problem(422, 'duplicate_security', 'A security is listed twice');
      }
      let transfers = 0;
      const changes: HoldingsUpdate['changes'] = [];
      for (const { sec, quantity } of targets) {
        const held = await this.#quantityOn(tx, accountId, sec, date);
        const diff = Math.round((quantity - held) * 1e10) / 1e10;
        if (diff === 0) continue;
        changes.push({
          securityId: sec.id,
          ticker: sec.ticker,
          name: sec.name,
          from: dec(held),
          to: dec(quantity),
        });
        const transfer = (day: string, by: number) =>
          tx.insert(investmentTransactions).values({
            id: uuidv7(),
            householdId: ctx.householdId,
            accountId,
            securityId: sec.id,
            date: day,
            type: by > 0 ? 'transfer_in' : 'transfer_out',
            quantity: dec(by),
            // Cash costs what it's worth; a security's cost isn't known from a count (I4).
            price: sec.type === 'cash' ? '1' : null,
            amountMinor: 0,
            feesMinor: 0,
            description: HOLDINGS_UPDATED,
            source: 'manual',
            createdByMemberId: ctx.memberId,
          });
        await transfer(date, diff);
        // A later update said what it held then, and still does: the difference stops there.
        // Trades in between move it, as they would have.
        const [later] = await tx
          .select({ date: investmentTransactions.date })
          .from(investmentTransactions)
          .where(
            and(
              eq(investmentTransactions.accountId, accountId),
              eq(investmentTransactions.securityId, sec.id),
              gt(investmentTransactions.date, date),
              eq(investmentTransactions.description, HOLDINGS_UPDATED),
            ),
          )
          .orderBy(asc(investmentTransactions.date))
          .limit(1);
        if (later) await transfer(later.date, -diff);
        await this.#replay(tx, ctx, accountId, sec);
        transfers++;
      }
      if (transfers > 0 || priced) await this.#revalue(tx, ctx, [accountId]);
      await activity.record({
        action: 'investment_holdings.updated',
        targetType: 'account',
        targetId: accountId,
        accountId,
        metadata: { date, transfers },
      });
      return { dryRun: false, date, transfers, changes };
    }
  }

  /** What an account held of a security at the end of a day, from its trades. */
  async #quantityOn(tx: Executor, accountId: string, sec: SecurityRow, date: string) {
    const rows = await tx
      .select()
      .from(investmentTransactions)
      .where(
        and(
          eq(investmentTransactions.accountId, accountId),
          eq(investmentTransactions.securityId, sec.id),
          lte(investmentTransactions.date, date),
        ),
      )
      .orderBy(asc(investmentTransactions.date), asc(investmentTransactions.createdAt));
    return replayLots(
      rows.map((t): LotTransaction => ({
        id: t.id,
        date: t.date,
        type: t.type,
        quantity: num(t.quantity),
        price: num(t.price),
        amountMinor: t.amountMinor,
        feesMinor: t.feesMinor,
      })),
      10 ** minorUnitExponent(sec.currency),
    ).quantity;
  }

  /** The household's cash in a currency, or a new one. */
  async #cashFor(tx: Executor, ctx: HouseholdContext, currency: string): Promise<SecurityRow> {
    const [found] = await tx
      .select()
      .from(securities)
      .where(
        and(
          eq(securities.type, 'cash'),
          eq(securities.currency, currency),
          isNull(securities.ticker),
          isNull(securities.providerSecurityId),
        ),
      )
      .limit(1);
    if (found) return found;
    const [made] = await tx
      .insert(securities)
      .values({
        id: uuidv7(),
        householdId: ctx.householdId,
        ticker: null,
        name: 'Cash',
        type: 'cash',
        currency,
      })
      .returning();
    return made!;
  }

  /** A price set by hand for a security (I16): it wins until it's replaced or cleared. */
  async setPrice(
    ctx: HouseholdContext,
    securityId: string,
    price: { price: number; asOf?: string } | null,
  ): Promise<void> {
    if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t set prices.');
    await this.scope.run(ctx, async (tx, activity) => {
      // Dated the household's today, the day the revalue runs through, not UTC's (#580).
      const today = await this.#today(tx, ctx);
      const [row] = await tx
        .update(securities)
        .set(
          price
            ? {
                manualPrice: dec(price.price),
                manualPriceAsOf: price.asOf ?? today,
              }
            : { manualPrice: null, manualPriceAsOf: null },
        )
        .where(eq(securities.id, securityId))
        .returning({ id: securities.id });
      if (!row) throw problems.notFound();
      // The accounts you own that hold it are revalued now; the rest with the worker's next pass.
      const levels = await accessLevels(tx);
      const holders = await tx
        .selectDistinct({ accountId: holdings.accountId })
        .from(holdings)
        .where(eq(holdings.securityId, securityId));
      await revalueHoldingAccounts(
        tx,
        today,
        holders.map((h) => h.accountId).filter((id) => levels.get(id) === 'owner'),
      );
      await activity.record({
        action: price ? 'security.price_set' : 'security.price_cleared',
        targetType: 'security',
        targetId: securityId,
        metadata: price ? { price: price.price } : {},
      });
    });
  }

  /**
   * The household's asset class and sector for a security (#145, I7), over Fiscus's own; null
   * goes back to it. Every security in the household with its ticker takes it, as holdings
   * merge by ticker (I1).
   */
  async setClassification(
    ctx: HouseholdContext,
    securityId: string,
    input: SetClassification,
  ): Promise<void> {
    if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t classify securities.');
    await this.scope.run(ctx, async (tx, activity) => {
      const [sec] = await tx.select().from(securities).where(eq(securities.id, securityId));
      if (!sec) throw problems.notFound();
      await tx
        .update(securities)
        .set({ assetClass: input.assetClass, sector: input.sector })
        .where(
          sec.ticker
            ? sql`upper(${securities.ticker}) = upper(${sec.ticker})`
            : eq(securities.id, securityId),
        );
      await activity.record({
        action: 'security.classified',
        targetType: 'security',
        targetId: securityId,
        metadata: { assetClass: input.assetClass, sector: input.sector !== null },
      });
    });
  }

  /** The accounts' balances from their holdings, through the household's today (#142). */
  async #revalue(tx: Executor, ctx: HouseholdContext, accountIds: string[]) {
    await revalueHoldingAccounts(tx, await this.#today(tx, ctx), accountIds);
  }

  /** The household's today, in its time zone. */
  async #today(tx: Executor, ctx: HouseholdContext): Promise<string> {
    const [h] = await tx
      .select({ timezone: households.timezone })
      .from(households)
      .where(eq(households.id, ctx.householdId));
    return todayIn(h!.timezone);
  }

  /** Owners only (row-level security says so too); trades come from the bank on a synced one. */
  async #ownManual(tx: Executor, accountId: string) {
    const level = (await accessLevels(tx)).get(accountId);
    if (level !== 'owner') {
      throw level
        ? problems.forbidden('Only the account’s owners change it.')
        : problems.notFound();
    }
    const [a] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
    if (!a) throw problems.notFound();
    if (!INVESTMENT_TYPES.has(a.type)) {
      throw new Problem(422, 'not_investment', 'Only an investment account holds securities');
    }
    if (a.connectionId) {
      throw new Problem(
        409,
        'synced_account',
        'This account’s trades come from its bank',
        'Only an account with no bank connection takes trades entered by hand.',
      );
    }
    return a;
  }

  /** The household's security for a ticker, or a new one. */
  async #securityFor(
    tx: Executor,
    ctx: HouseholdContext,
    s: NonNullable<CreateInvestmentTransaction['security']>,
    currency: string,
  ): Promise<SecurityRow> {
    if (s.ticker) {
      const [found] = await tx
        .select()
        .from(securities)
        .where(
          and(
            sql`upper(${securities.ticker}) = upper(${s.ticker})`,
            sql`${securities.providerSecurityId} IS NULL`,
          ),
        );
      if (found) return found;
    } else {
      // A fund with no ticker (a 401(k)'s trust) is known by its name, in its currency.
      const [found] = await tx
        .select()
        .from(securities)
        .where(
          and(
            isNull(securities.ticker),
            isNull(securities.providerSecurityId),
            sql`${securities.type} <> 'cash'`,
            eq(securities.currency, currency),
            sql`lower(btrim(${securities.name})) = lower(btrim(${s.name}))`,
          ),
        )
        .limit(1);
      if (found) return found;
    }
    const [made] = await tx
      .insert(securities)
      .values({
        id: uuidv7(),
        householdId: ctx.householdId,
        ticker: s.ticker?.toUpperCase() ?? null,
        name: s.name,
        type: s.type,
        currency,
      })
      .returning();
    return made!;
  }

  /** Rebuilds one manual account's lots and holding in a security from its trades (I5). */
  async #replay(tx: Executor, ctx: HouseholdContext, accountId: string, sec: SecurityRow) {
    const rows = await tx
      .select()
      .from(investmentTransactions)
      .where(
        and(
          eq(investmentTransactions.accountId, accountId),
          eq(investmentTransactions.securityId, sec.id),
        ),
      )
      .orderBy(asc(investmentTransactions.date), asc(investmentTransactions.createdAt));
    const r = replayLots(
      rows.map((t): LotTransaction => ({
        id: t.id,
        date: t.date,
        type: t.type,
        quantity: num(t.quantity),
        price: num(t.price),
        amountMinor: t.amountMinor,
        feesMinor: t.feesMinor,
      })),
      10 ** minorUnitExponent(sec.currency),
    );
    await tx.delete(lots).where(and(eq(lots.accountId, accountId), eq(lots.securityId, sec.id)));
    if (r.lots.length > 0) {
      await tx.insert(lots).values(
        r.lots.map((l) => ({
          id: uuidv7(),
          householdId: ctx.householdId,
          accountId,
          securityId: sec.id,
          transactionId: l.transactionId,
          acquiredOn: l.acquiredOn,
          quantity: dec(l.quantity),
          remaining: dec(l.remaining),
          costMinor: l.costMinor,
        })),
      );
    }
    await tx
      .insert(holdings)
      .values({
        id: uuidv7(),
        householdId: ctx.householdId,
        accountId,
        securityId: sec.id,
        quantity: dec(r.quantity),
        costBasisMinor: r.costBasisMinor,
        price: r.price === null ? null : dec(r.price),
        priceAsOf: r.priceAsOf,
        source: 'manual',
      })
      .onConflictDoUpdate({
        target: [holdings.accountId, holdings.securityId],
        set: {
          quantity: dec(r.quantity),
          costBasisMinor: r.costBasisMinor,
          price: r.price === null ? null : dec(r.price),
          priceAsOf: r.priceAsOf,
          updatedAt: new Date(),
        },
      });
  }
}

/**
 * The price a holding is valued at (I16): one set by hand wins; otherwise the newest of the
 * server's close for its ticker and the bank's (or the last trade's) price.
 */
/** A close's key: its ticker and the currency it's quoted in ('' when not recorded). */
const closeKey = (symbol: string, currency: string) =>
  `${symbol.toUpperCase()}|${currency.toUpperCase()}`;

function priceFor(
  s: SecurityRow,
  holding: typeof holdings.$inferSelect,
  latest: Map<string, { price: number; asOf: string }>,
): { price: number | null; asOf: string | null; source: Holding['priceSource'] } {
  // Cash is worth its face value.
  if (s.type === 'cash') return { price: 1, asOf: null, source: null };
  if (s.manualPrice !== null) {
    return { price: Number(s.manualPrice), asOf: s.manualPriceAsOf, source: 'manual' };
  }
  const own = {
    price: num(holding.price),
    asOf: holding.priceAsOf,
    source: (holding.source === 'provider' ? 'bank' : 'trade') as Holding['priceSource'],
  };
  // Quoted in its currency, or with none recorded (taken as its own): the newer of the two.
  const [quoted, unknown] = s.ticker
    ? [latest.get(closeKey(s.ticker, s.currency)), latest.get(closeKey(s.ticker, ''))]
    : [];
  const server = !quoted ? unknown : !unknown || quoted.asOf >= unknown.asOf ? quoted : unknown;
  if (server && (own.price === null || server.asOf >= (own.asOf ?? ''))) {
    return { price: server.price, asOf: server.asOf, source: 'provider' };
  }
  return own.price === null ? { price: null, asOf: null, source: null } : own;
}

function toApi(
  t: typeof investmentTransactions.$inferSelect,
  s: SecurityRow | null,
): InvestmentTransaction {
  return {
    id: t.id,
    accountId: t.accountId,
    security: s ? security(s) : null,
    date: t.date,
    type: t.type,
    quantity: t.quantity === null ? null : dec(Number(t.quantity)),
    price: t.price === null ? null : dec(Number(t.price)),
    amountMinor: t.amountMinor,
    feesMinor: t.feesMinor,
    description: t.description,
    source: t.source,
  };
}

async function record(
  activity: HouseholdActivity,
  action: string,
  targetId: string,
  accountId: string,
  metadata: Record<string, unknown>,
) {
  await activity.record({
    action,
    targetType: 'investment_transaction',
    targetId,
    accountId,
    metadata,
  });
}
