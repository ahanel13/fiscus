// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto } from '@fiscus/crypto';
import {
  accounts,
  balanceSnapshots,
  type Database,
  readStoredValuations,
  systemContext,
  withContext,
} from '@fiscus/db';
import { describeError } from '@fiscus/env';
import { recomputeBalances } from '@fiscus/ledger';
import { todayIn } from '@fiscus/shared';
import { Logger } from '@nestjs/common';
import { and, eq, isNotNull, isNull, max, sql } from 'drizzle-orm';
import { RentCastProvider, type ValuationProvider, ValuationUnavailable } from './rentcast.js';

// Homes and cars valued by hand (#152, investments walkthrough §5, I13, I15), the worker's side.
// Each look (hourly):
// - a trend carries each value forward to today, so net worth moves between the values you set;
// - when the server has a home value provider, each home with an address is asked about when due
//   (about once a month, or soon after its address is set or "Check again"): only its address is
//   sent. The estimate is kept as a suggestion; nothing is applied on its own. A provider that's
//   down, refuses the key, or is over its limit is tried again the next day.

const DAY = 86_400_000;
export const RECHECK_AFTER_MS = 30 * DAY;
const RETRY_AFTER_MS = DAY;
/** At most this many estimates a look: well inside a free plan. */
const PER_LOOK = 10;

export interface HomeValuesOptions {
  checkEveryMs: number;
  now?: () => Date;
  /** For tests: the provider to use instead of the one configured. */
  provider?: ValuationProvider | null;
}

export class HomeValues {
  readonly #db: Database;
  readonly #crypto: FieldCrypto;
  readonly #options: HomeValuesOptions;
  readonly #logger: Pick<Logger, 'log' | 'warn' | 'error'>;
  #lastCheck = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(
    db: Database,
    crypto: FieldCrypto,
    options: Partial<HomeValuesOptions> = {},
    logger?: Pick<Logger, 'log' | 'warn' | 'error'>,
  ) {
    this.#db = db;
    this.#crypto = crypto;
    this.#options = { checkEveryMs: 60 * 60_000, ...options };
    this.#logger = logger ?? new Logger('HomeValues');
  }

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
    const now = this.#now().getTime();
    if (now - this.#lastCheck < this.#options.checkEveryMs) return;
    this.#lastCheck = now;
    await this.trends();
    await this.estimates();
  }

  /** Carries each trend forward to today. Returns the accounts brought up to date. */
  async trends(): Promise<number> {
    let done = 0;
    try {
      const { rows } = await this.#db.execute<{ household_id: string; timezone: string }>(
        sql`SELECT household_id, timezone FROM fiscus_trend_households()`,
      );
      for (const { household_id: householdId, timezone } of rows) {
        const today = todayIn(timezone, this.#now());
        try {
          done += await withContext(this.#db, systemContext(householdId), async (tx) => {
            const stale = await tx
              .select({ id: accounts.id, latest: max(balanceSnapshots.asOf) })
              .from(accounts)
              .leftJoin(balanceSnapshots, eq(balanceSnapshots.accountId, accounts.id))
              .where(
                and(
                  isNotNull(accounts.valueTrendBps),
                  eq(accounts.balanceMode, 'value'),
                  isNull(accounts.connectionId),
                  isNull(accounts.historyCopyId),
                  isNull(accounts.closedAt),
                ),
              )
              .groupBy(accounts.id);
            let n = 0;
            for (const a of stale) {
              if (a.latest !== null && a.latest < today) {
                await recomputeBalances(tx, a.id);
                n++;
              }
            }
            return n;
          });
        } catch (error) {
          this.#logger.error(`Trends for ${householdId} failed: ${describeError(error)}`);
        }
      }
    } catch (error) {
      this.#logger.error(`Trends failed: ${describeError(error)}`);
    }
    return done;
  }

  /** Asks the provider about homes that are due. Returns how many it asked about. */
  async estimates(): Promise<number> {
    let asked = 0;
    try {
      const provider = await this.#provider();
      if (!provider) return 0;
      const { rows } = await this.#db.execute<{ household_id: string; account_id: string }>(
        sql`SELECT household_id, account_id FROM fiscus_estimates_due(${PER_LOOK})`,
      );
      for (const { household_id: householdId, account_id: accountId } of rows) {
        const outcome = await withContext(this.#db, systemContext(householdId), async (tx) => {
          const [a] = await tx
            .select({ addressEnc: accounts.addressEnc, currency: accounts.currency })
            .from(accounts)
            .where(eq(accounts.id, accountId));
          if (!a?.addressEnc) return 'skipped' as const;
          const now = this.#now();
          const keep = async (estimate: Awaited<ReturnType<ValuationProvider['estimate']>>) =>
            tx
              .update(accounts)
              .set(
                estimate
                  ? {
                      estimateMinor: estimate.valueMinor,
                      estimateLowMinor: estimate.lowMinor,
                      estimateHighMinor: estimate.highMinor,
                      estimateProvider: provider.name,
                      estimateAt: now,
                      estimateStatus: 'ok',
                      estimateDueAt: new Date(now.getTime() + RECHECK_AFTER_MS),
                    }
                  : {
                      estimateStatus: 'not_found',
                      estimateAt: now,
                      estimateDueAt: new Date(now.getTime() + RECHECK_AFTER_MS),
                    },
              )
              .where(eq(accounts.id, accountId));
          // The provider values in US dollars.
          if (a.currency !== 'USD') {
            await keep(null);
            return 'skipped' as const;
          }
          const address = await this.#crypto.decrypt(
            { householdId, table: 'accounts', column: 'address_enc', rowId: accountId },
            a.addressEnc,
          );
          try {
            await keep(await provider.estimate(address));
            return 'asked' as const;
          } catch (error) {
            if (!(error instanceof ValuationUnavailable)) throw error;
            await tx
              .update(accounts)
              .set({ estimateDueAt: new Date(now.getTime() + RETRY_AFTER_MS) })
              .where(eq(accounts.id, accountId));
            return 'unavailable' as const;
          }
        });
        if (outcome === 'asked') asked++;
        if (outcome === 'unavailable') {
          this.#logger.warn(`Home value provider ${provider.name} unavailable; trying tomorrow`);
          break;
        }
      }
    } catch (error) {
      this.#logger.error(`Home value estimates failed: ${describeError(error)}`);
    }
    return asked;
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  async #provider(): Promise<ValuationProvider | null> {
    if (this.#options.provider !== undefined) return this.#options.provider;
    const stored = await this.#db.transaction((tx) => readStoredValuations(tx, this.#crypto));
    if (!stored?.apiKey) return null;
    switch (stored.provider) {
      case 'rentcast':
        return new RentCastProvider(stored.apiKey);
    }
  }
}
