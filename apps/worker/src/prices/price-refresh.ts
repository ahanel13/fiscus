// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto } from '@fiscus/crypto';
import { type Database, readStoredPrices, systemContext, withContext } from '@fiscus/db';
import { describeError } from '@fiscus/env';
import { revalueHoldingAccounts } from '@fiscus/ledger';
import { BENCHMARK_TICKERS, todayIn } from '@fiscus/shared';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { FinnhubProvider } from './finnhub.js';
import { type PriceProvider, ProviderUnavailable, type Quote } from './provider.js';

// The daily price refresh (#143, investments walkthrough I16). Once a day, when the server has a
// price provider, the worker asks it for every ticker any household holds (fiscus_held_tickers:
// tickers only, never who holds them), and the benchmarks' few index funds (#147), and records
// the closes (fiscus_record_prices). A ticker the
// provider doesn't know is skipped; households set its price by hand. If the provider can't be
// reached, it stops and keeps the last prices, each with its date: nothing breaks.
//
// After each look, investment accounts entered by hand are revalued from their holdings at the
// newest prices (#142), so net worth follows the market. It writes only what changed.

export interface PriceRefreshOptions {
  /** How often it looks; it fetches at most once a day. */
  checkEveryMs: number;
  /** Between calls, to stay inside the provider's rate limit. */
  spacingMs: number;
  now?: () => Date;
  /** For tests: the provider to use instead of the one configured. */
  provider?: PriceProvider | null;
}

export const DEFAULT_PRICE_REFRESH: PriceRefreshOptions = {
  checkEveryMs: 60 * 60_000,
  spacingMs: 1_100,
};

export class PriceRefresh {
  readonly #db: Database;
  readonly #crypto: FieldCrypto;
  readonly #options: PriceRefreshOptions;
  readonly #logger: Pick<Logger, 'log' | 'warn' | 'error'>;
  #lastCheck = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  /** Tickers the provider didn't know today: not asked again until tomorrow. */
  #unknown = new Set<string>();
  #unknownOn = '';

  constructor(
    db: Database,
    crypto: FieldCrypto,
    options: Partial<PriceRefreshOptions> = {},
    logger?: Pick<Logger, 'log' | 'warn' | 'error'>,
  ) {
    this.#db = db;
    this.#crypto = crypto;
    this.#options = { ...DEFAULT_PRICE_REFRESH, ...options };
    this.#logger = logger ?? new Logger('PriceRefresh');
  }

  /** Looks every minute; fetches at most once a day. */
  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      if (!this.#running) this.#running = this.maybePass().finally(() => (this.#running = null));
    }, 60_000);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  async maybePass(): Promise<void> {
    const now = (this.#options.now?.() ?? new Date()).getTime();
    if (now - this.#lastCheck < this.#options.checkEveryMs) return;
    this.#lastCheck = now;
    try {
      await this.pass();
    } catch (error) {
      this.#logger.error(`Price refresh failed: ${describeError(error)}`);
    }
    await this.revalue();
  }

  /** Revalues each household's investment accounts entered by hand. Returns the days changed. */
  async revalue(): Promise<number> {
    const now = this.#options.now?.() ?? new Date();
    let changed = 0;
    try {
      const { rows } = await this.#db.execute<{ household_id: string; timezone: string }>(
        sql`SELECT household_id, timezone FROM fiscus_holding_households()`,
      );
      for (const { household_id: householdId, timezone } of rows) {
        try {
          const r = await withContext(this.#db, systemContext(householdId), (tx) =>
            revalueHoldingAccounts(tx, todayIn(timezone, now)),
          );
          changed += r.changed;
        } catch (error) {
          this.#logger.error(
            `Revaluing holdings for ${householdId} failed: ${describeError(error)}`,
          );
        }
      }
    } catch (error) {
      this.#logger.error(`Revaluing holdings failed: ${describeError(error)}`);
    }
    return changed;
  }

  /**
   * Fetches today's close for each ticker held that doesn't have one yet: once a day each, and a
   * ticker someone starts holding later in the day is priced at the next look, not tomorrow. One
   * the provider didn't know is asked again tomorrow. Returns how many prices it recorded.
   */
  async pass(): Promise<number> {
    const provider = await this.#provider();
    if (!provider) return 0;
    const today = (this.#options.now?.() ?? new Date()).toISOString().slice(0, 10);
    const { rows: held } = await this.#db.execute<{ symbol: string }>(
      // What's held, and the benchmarks' tickers (#147): public, so asking reveals nothing.
      sql`SELECT h.symbol FROM (
            SELECT symbol FROM fiscus_held_tickers()
            UNION SELECT unnest(${sql.param([...BENCHMARK_TICKERS])}::text[])
          ) h
          WHERE NOT EXISTS (SELECT 1 FROM prices p WHERE p.symbol = h.symbol
            AND p.provider = ${provider.name} AND p.fetched_at::date = ${today}::date)
          ORDER BY h.symbol`,
    );
    if (this.#unknownOn !== today) {
      this.#unknownOn = today;
      this.#unknown.clear();
    }
    const rows = held.filter((r) => !this.#unknown.has(r.symbol));
    const quotes: Quote[] = [];
    for (const [i, { symbol }] of rows.entries()) {
      if (i > 0 && this.#options.spacingMs > 0) {
        await new Promise((r) => setTimeout(r, this.#options.spacingMs));
      }
      try {
        const q = await provider.quote(symbol);
        if (q) quotes.push(q);
        else this.#unknown.add(symbol);
      } catch (error) {
        if (error instanceof ProviderUnavailable) {
          this.#logger.warn(`Price provider ${provider.name} unavailable; keeping the last prices`);
          break;
        }
        throw error;
      }
    }
    if (quotes.length === 0) return 0;
    const { rows: recorded } = await this.#db.execute<{ n: number }>(
      sql`SELECT fiscus_record_prices(${JSON.stringify(quotes)}::jsonb, ${provider.name}) AS n`,
    );
    this.#logger.log(`Recorded ${recorded[0]?.n ?? 0} prices from ${provider.name}`);
    return recorded[0]?.n ?? 0;
  }

  async #provider(): Promise<PriceProvider | null> {
    if (this.#options.provider !== undefined) return this.#options.provider;
    const stored = await this.#db.transaction((tx) => readStoredPrices(tx, this.#crypto));
    if (!stored?.apiKey) return null;
    switch (stored.provider) {
      case 'finnhub':
        return new FinnhubProvider(stored.apiKey);
    }
  }
}
