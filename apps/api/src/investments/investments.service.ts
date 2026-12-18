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
  type Benchmark,
  BENCHMARKS,
  benchmarkReturn,
  benchmarkStart,
  classify,
  guessTaxTreatment,
  type AllocationTarget,
  type CreateInvestmentTransaction,
  type Holding,
  type ImportStatement,
  type InvestmentPerformance,
  type InvestmentPerformanceQuery,
  type InvestmentsOverview,
  type InvestmentTransaction,
  type Lens,
  minorUnitExponent,
  type Security,
  type SetClassification,
  type StatementImport,
  todayIn,
  type UpdateHoldings,
} from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, asc, between, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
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
class DryRun<T = HoldingsUpdate> extends Error {
  constructor(readonly result: T) {
    super('dry run');
  }
}

/** What Update holdings' transfers say: each marks what the account held that day. */
const HOLDINGS_UPDATED = 'Holdings updated';
const TRADE_TYPES = new Set(['buy', 'sell', 'split', 'transfer_in', 'transfer_out']);
const OUT_TYPES = new Set(['sell', 'transfer_out']);
/** What an imported row says when the brokerage gave it no words. */
const TYPE_WORDS: Record<ImportStatement['activity'][number]['type'], string> = {
  buy: 'Buy',
  sell: 'Sell',
  dividend: 'Dividend',
  interest: 'Interest',
  fee: 'Fee',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  transfer_in: 'Transfer in',
  transfer_out: 'Transfer out',
  split: 'Split',
  other: 'Other',
};

/** A ticker's type from the symbol directory (#142): a file that doesn't say. */
async function directoryType(tx: Executor, ticker: string): Promise<Security['type']> {
  const { rows } = await tx.execute<{ kind: string }>(
    sql`SELECT kind FROM symbol_directory WHERE symbol = ${ticker.toUpperCase()}`,
  );
  const kind = rows[0]?.kind;
  return kind === 'etf'
    ? 'etf'
    : kind === 'fund'
      ? 'mutual_fund'
      : kind === 'stock'
        ? 'stock'
        : 'other';
}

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
    const listed = await this.accountsService.list(ctx, lens, 'open');
    const visible = listed.filter((a) => INVESTMENT_TYPES.has(a.type));
    // Homes and land (#146): real estate in allocation, in currency with the household's.
    const realEstate = listed
      .filter((a) => a.type === 'property' && a.includeInNetWorth)
      .map((a) => ({
        id: a.id,
        name: a.name,
        balanceMinor: a.balance?.amountMinor ?? null,
        ownerIds: a.owners.map((o) => o.memberId),
        currency: a.currency,
      }));
    return this.scope.run(ctx, async (tx) => {
      const [h] = await tx
        .select({ currency: households.baseCurrency, target: households.allocationTarget })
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
          taxTreatment: a.taxTreatment ?? guessTaxTreatment(a.type, a.name, a.subtype),
          taxTreatmentGuessed: a.taxTreatment === null,
        })),
        holdings: list,
        realEstate: realEstate
          .filter((r) => r.currency === h!.currency)
          .map(({ currency: _currency, ...r }) => r),
        target: (h!.target as InvestmentsOverview['target']) ?? null,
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
        ...realizedIn(inputs.realized, measuredFrom, to),
        measuredFrom,
        benchmark: query.benchmark
          ? await benchmarkOver(tx, query.benchmark, measuredFrom, to)
          : null,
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
        sec = await this.#securityFor(tx, ctx, input.security, account.currency, account.type);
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
          sec = await this.#securityFor(tx, ctx, p.security!, account.currency, account.type);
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

  /**
   * One account of a brokerage's statement into an account entered by hand (#142): its activity,
   * each with what it did to the cash, and its positions on `asOf`. Over the days the activity
   * covers, it says what happened, so "Holdings updated" entries there are replaced; what was
   * held the day before is worked back from the positions, and the positions on `asOf` are
   * then matched as Update holdings would (nothing changes when the activity explains it all).
   * Activity already in (by its id) is skipped, so a statement can be imported again.
   */
  async importStatement(
    ctx: HouseholdContext,
    accountId: string,
    input: ImportStatement,
    dryRun = false,
  ): Promise<StatementImport> {
    try {
      return await this.scope.run(ctx, async (tx, activity) => {
        const result = await this.#importStatement(tx, activity, ctx, accountId, input);
        if (dryRun) throw new DryRun(result);
        return result;
      });
    } catch (e) {
      if (e instanceof DryRun) return { ...(e.result as StatementImport), dryRun: true };
      throw e;
    }
  }

  async #importStatement(
    tx: Executor,
    activity: HouseholdActivity,
    ctx: HouseholdContext,
    accountId: string,
    input: ImportStatement,
  ): Promise<StatementImport> {
    const account = await this.#ownManual(tx, accountId);
    const today = await this.#today(tx, ctx);
    if (input.asOf && input.asOf > today) {
      throw new Problem(422, 'future_date', 'The statement is for a day that hasn’t come');
    }
    const late = input.activity.find((a) => a.date > today);
    if (late) throw new Problem(422, 'future_date', 'The statement has activity in the future');
    const minorPerUnit = 10 ** minorUnitExponent(account.currency);
    const units = (m: number) => m / minorPerUnit;
    const problemsFound: string[] = [];

    // Securities, by ticker or name; one the file doesn't type is typed by the symbol directory.
    const resolved = new Map<string, SecurityRow>();
    const resolve = async (s: ImportStatement['activity'][number]['security'] & object) => {
      const key = s.ticker ? `t:${s.ticker.toUpperCase()}` : `n:${s.name.toLowerCase()}`;
      let sec = resolved.get(key);
      if (!sec) {
        sec = await this.#securityFor(
          tx,
          ctx,
          {
            ...(s.ticker ? { ticker: s.ticker } : {}),
            name: s.name,
            type: s.type === 'other' && s.ticker ? await directoryType(tx, s.ticker) : s.type,
          },
          account.currency,
          account.type,
        );
        resolved.set(key, sec);
      }
      return sec;
    };
    const cash = await this.#cashFor(tx, ctx, account.currency);
    const touched = new Map<string, SecurityRow>([[cash.id, cash]]);

    const dates = input.activity.map((a) => a.date).sort();
    const from = dates[0] ?? null;
    const to = dates.at(-1) ?? null;
    const asOf = input.asOf ?? to!;
    const dayBefore = from ? addDays(from, -1) : null;

    // Over what the activity covers, it says what happened: what Update holdings said there goes.
    let replaced = 0;
    if (from && dayBefore && input.positions) {
      const gone = await tx
        .delete(investmentTransactions)
        .where(
          and(
            eq(investmentTransactions.accountId, accountId),
            eq(investmentTransactions.description, HOLDINGS_UPDATED),
            between(investmentTransactions.date, dayBefore, asOf),
          ),
        )
        .returning({ securityId: investmentTransactions.securityId });
      replaced = gone.length;
      for (const g of gone) {
        if (!g.securityId || touched.has(g.securityId)) continue;
        const [sec] = await tx.select().from(securities).where(eq(securities.id, g.securityId));
        if (sec) touched.set(sec.id, sec);
      }
    }

    // The activity, each with what it did to the cash. A day's money in goes before its money
    // out, so the cash never dips below what it held.
    const known = new Set(
      (
        await tx
          .select({ id: investmentTransactions.providerTransactionId })
          .from(investmentTransactions)
          .where(eq(investmentTransactions.accountId, accountId))
      ).flatMap((r) => (r.id ? [r.id] : [])),
    );
    const inflow = (a: ImportStatement['activity'][number]) =>
      a.amountMinor > 0 || a.type === 'transfer_in' || a.type === 'split' ? 0 : 1;
    const ordered = [...input.activity].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : inflow(a) - inflow(b),
    );
    const base = Date.now();
    let seq = 0;
    let added = 0;
    let skipped = 0;
    const splits: { securityId: string; date: string; ratio: number }[] = [];
    for (const a of ordered) {
      if (known.has(a.id)) {
        skipped++;
        continue;
      }
      known.add(a.id);
      added++;
      const sec = a.security ? await resolve(a.security) : null;
      if (sec) touched.set(sec.id, sec);
      const row = (
        securityId: string,
        type: InvestmentTransaction['type'],
        quantity: number | null,
        price: number | null,
        amountMinor: number,
        suffix = '',
      ) => ({
        id: uuidv7(),
        householdId: ctx.householdId,
        accountId,
        securityId,
        date: a.date,
        type,
        quantity: quantity === null ? null : dec(quantity),
        price: price === null ? null : dec(price),
        amountMinor,
        feesMinor: suffix ? 0 : a.feesMinor,
        description: (a.description || TYPE_WORDS[a.type]).slice(0, 200),
        source: 'manual' as const,
        providerTransactionId: `${a.id}${suffix}`.slice(0, 120),
        createdByMemberId: ctx.memberId,
        createdAt: new Date(base + seq++),
      });
      const cashRow = (type: InvestmentTransaction['type'], signedUnits: number, suffix = '') =>
        row(cash.id, type, signedUnits, 1, a.amountMinor, suffix);
      const rows: ReturnType<typeof row>[] = [];
      switch (a.type) {
        case 'buy':
        case 'sell': {
          if (!sec || a.quantity === null) {
            problemsFound.push(`A ${a.type} on ${a.date} has no security or shares: left out`);
            added--;
            continue;
          }
          const sell = a.type === 'sell';
          rows.push(row(sec.id, a.type, sell ? -a.quantity : a.quantity, a.price, a.amountMinor));
          if (a.amountMinor !== 0) {
            const amount = units(Math.abs(a.amountMinor));
            rows.push({
              ...cashRow(sell ? 'transfer_in' : 'transfer_out', sell ? amount : -amount, ':cash'),
              amountMinor: 0,
            });
          }
          break;
        }
        case 'dividend':
        case 'interest':
        case 'other':
          if (a.amountMinor !== 0) rows.push(cashRow(a.type, units(a.amountMinor)));
          break;
        case 'fee':
          if (a.amountMinor !== 0) {
            rows.push({
              ...cashRow('fee', -units(Math.abs(a.amountMinor))),
              amountMinor: -Math.abs(a.amountMinor),
            });
          }
          break;
        case 'deposit':
        case 'withdrawal': {
          const amount = units(Math.abs(a.amountMinor));
          if (amount === 0) break;
          rows.push(
            a.amountMinor > 0 ? cashRow('transfer_in', amount) : cashRow('transfer_out', -amount),
          );
          break;
        }
        case 'transfer_in':
        case 'transfer_out':
          if (sec && a.quantity) {
            rows.push(
              row(sec.id, a.type, a.type === 'transfer_out' ? -a.quantity : a.quantity, null, 0),
            );
          }
          break;
        case 'split':
          if (sec && a.quantity && a.quantity > 0) {
            rows.push(row(sec.id, 'split', a.quantity, null, 0));
            splits.push({ securityId: sec.id, date: a.date, ratio: a.quantity });
          }
          break;
      }
      if (rows.length) await tx.insert(investmentTransactions).values(rows);
      else added--;
    }

    // What it held the day before the activity, worked back from the positions: what they say
    // now, less what the activity added since (through its splits).
    let opening: HoldingsUpdate['changes'] = [];
    let closing: HoldingsUpdate['changes'] = [];
    if (input.positions && input.asOf) {
      const finals = new Map<
        string,
        { sec: SecurityRow; quantity: number; price: number | null }
      >();
      for (const p of input.positions) {
        const sec = await resolve(p.security);
        touched.set(sec.id, sec);
        const had = finals.get(sec.id);
        finals.set(sec.id, {
          sec,
          quantity: (had?.quantity ?? 0) + p.quantity,
          price: p.price,
        });
      }
      // What it holds that the positions don't list: none of it now.
      const held = await tx
        .select({ security: securities })
        .from(holdings)
        .innerJoin(securities, eq(securities.id, holdings.securityId))
        .where(and(eq(holdings.accountId, accountId), sql`${holdings.quantity} <> 0`));
      for (const { security: sec } of held) touched.set(sec.id, sec);
      const all = [...touched.values()].filter((s) => s.id !== cash.id);
      const finalOf = (sec: SecurityRow) => finals.get(sec.id)?.quantity ?? 0;
      const cashFinal = units(input.cashMinor ?? 0);

      if (dayBefore) {
        const positions: UpdateHoldings['positions'] = [];
        for (const sec of all) {
          const factor = splits
            .filter((x) => x.securityId === sec.id && x.date > dayBefore && x.date <= input.asOf!)
            .reduce((f, x) => f * x.ratio, 1);
          const before = await this.#quantityOn(tx, accountId, sec, dayBefore);
          const now = await this.#netQuantityOn(tx, accountId, sec, input.asOf);
          let open = Math.round((before + (finalOf(sec) - now) / factor) * 1e10) / 1e10;
          if (open < 0) {
            problemsFound.push(
              `${sec.ticker ?? sec.name}: the activity adds more than the statement holds`,
            );
            open = 0;
          }
          positions.push({ securityId: sec.id, quantity: open });
        }
        const cashBefore = await this.#quantityOn(tx, accountId, cash, dayBefore);
        const cashNow = await this.#netQuantityOn(tx, accountId, cash, input.asOf);
        let cashOpen = cashBefore + (cashFinal - cashNow);
        if (cashOpen < 0) {
          problemsFound.push('Cash: the activity takes out more than the statement had');
          cashOpen = 0;
        }
        const r = await this.#updateHoldings(tx, activity, ctx, accountId, {
          date: dayBefore,
          positions,
          cashMinor: Math.round(cashOpen * minorPerUnit),
        });
        opening = r.changes;
      }
      const r = await this.#updateHoldings(tx, activity, ctx, accountId, {
        date: input.asOf,
        positions: all.map((sec) => {
          const f = finals.get(sec.id);
          // A fund no provider prices (no ticker) takes the statement's price, as typed in.
          return {
            securityId: sec.id,
            quantity: finalOf(sec),
            ...(f && f.price !== null && !sec.ticker ? { price: f.price } : {}),
          };
        }),
        cashMinor: input.cashMinor ?? 0,
      });
      closing = r.changes;
    }

    for (const sec of touched.values()) await this.#replay(tx, ctx, accountId, sec);
    await this.#revalue(tx, ctx, [accountId]);
    await activity.record({
      action: 'investment_statement.imported',
      targetType: 'account',
      targetId: accountId,
      accountId,
      metadata: { from, to, asOf: input.asOf, added, skipped, replaced },
    });
    return {
      dryRun: false,
      from,
      to,
      added,
      skipped,
      replaced,
      opening,
      closing,
      problems: problemsFound,
    };
  }

  /** What an account held of a security at the end of a day, from its trades. */
  async #quantityOn(tx: Executor, accountId: string, sec: SecurityRow, date: string) {
    return (await this.#replayOn(tx, accountId, sec, date)).quantity;
  }

  /**
   * The same, less what went out that wasn't there (#142): negative when the trades sold or spent
   * more than they'd brought in, so what was held before them can be worked back.
   */
  async #netQuantityOn(tx: Executor, accountId: string, sec: SecurityRow, date: string) {
    const r = await this.#replayOn(tx, accountId, sec, date);
    return Math.round((r.quantity - r.oversold) * 1e10) / 1e10;
  }

  async #replayOn(tx: Executor, accountId: string, sec: SecurityRow, date: string) {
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
    );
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

  /** The household's target mix of asset classes (#148, I7), or none; not viewers. */
  async setTarget(ctx: HouseholdContext, target: AllocationTarget | null): Promise<void> {
    if (ctx.role === 'viewer') throw problems.forbidden('Viewers don’t set a target mix.');
    await this.scope.run(ctx, async (tx, activity) => {
      // Only the classes aimed for: a 0 is the same as leaving it out.
      const kept = target
        ? Object.fromEntries(Object.entries(target).filter(([, v]) => (v ?? 0) > 0))
        : null;
      await tx
        .update(households)
        .set({ allocationTarget: kept })
        .where(eq(households.id, ctx.householdId));
      await activity.record({
        action: kept ? 'allocation_target.set' : 'allocation_target.cleared',
        targetType: 'household',
        targetId: ctx.householdId,
        metadata: kept ? { target: kept } : {},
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
    /** The account it's bought in: a new one in a crypto account is a coin (#146, I14). */
    accountType?: string,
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
        // "Stock" is only the default: entered in a crypto account, it's a coin.
        type: accountType === 'crypto' && s.type === 'stock' ? 'crypto' : s.type,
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
  // A coin isn't priced by a ticker's close: "BTC" is a listed fund's ticker too (#146).
  const [quoted, unknown] =
    s.ticker && s.type !== 'crypto'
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

/** Gains realized by sells from `from` through `to`, and how many have no known cost (#144). */
function realizedIn(
  sells: readonly { date: string; gainMinor: number | null }[],
  from: string,
  to: string,
): { realizedMinor: number; realizedUnknown: number } {
  let realizedMinor = 0;
  let realizedUnknown = 0;
  for (const s of sells) {
    if (s.date < from || s.date > to) continue;
    if (s.gainMinor === null) realizedUnknown++;
    else realizedMinor += s.gainMinor;
  }
  return { realizedMinor, realizedUnknown };
}

/**
 * A benchmark's return over what's measured (#147): from the close before the first day, or from
 * the first close the server has for it when that's later. Null with no prices for it yet.
 */
async function benchmarkOver(
  tx: Executor,
  name: Benchmark,
  from: string,
  to: string,
): Promise<InvestmentPerformance['benchmark']> {
  const tickers = Object.keys(BENCHMARKS[name].weights);
  const { rows } = await tx.execute<{ symbol: string; as_of: string; close: string }>(sql`
    SELECT symbol, as_of::text, close::text FROM prices
    WHERE symbol = ANY (${sql.param(tickers)}::text[]) AND as_of <= ${to}::date
      AND (currency IS NULL OR upper(currency) = 'USD')
    ORDER BY symbol, as_of`);
  const closes = new Map<string, { asOf: string; close: number }[]>();
  for (const r of rows) {
    const list = closes.get(r.symbol) ?? [];
    list.push({ asOf: r.as_of, close: Number(r.close) });
    closes.set(r.symbol, list);
  }
  const first = benchmarkStart(name, closes);
  if (!first) return null;
  const dayBefore = addDays(from, -1);
  const start = first > dayBefore ? first : dayBefore;
  if (start >= to) return null;
  const r = benchmarkReturn(name, closes, start, to);
  return r === null
    ? null
    : { name, label: BENCHMARKS[name].label, from: start === dayBefore ? from : start, return: r };
}
