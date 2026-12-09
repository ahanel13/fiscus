// SPDX-License-Identifier: AGPL-3.0-or-later
import { FieldCrypto, type HouseholdFieldContext } from '@fiscus/crypto';
import { accounts, type Executor, households, readStoredValuationsValue } from '@fiscus/db';
import { accessLevels, recomputeBalances } from '@fiscus/ledger';
import { type AccountValuation, type SetValuation, todayIn } from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Problem, problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';
import { AccountsService } from './accounts.service.js';

// A home or car valued by hand (#152, investments walkthrough §5, I13, I15). Its trend moves the
// value between the ones you set; a home's address is what the server's home value provider is
// asked about (the worker asks about once a month, or when you check again), and its estimate is
// a suggestion you can use, never applied on its own. The address is encrypted and owners only.

const notValuedByHand = () =>
  new Problem(
    422,
    'not_valued_by_hand',
    'Only an account you value by hand has a trend',
    'Its balance follows its transactions, or its bank.',
  );

@Injectable()
export class ValuationService {
  constructor(
    private readonly scope: HouseholdScope,
    private readonly crypto: FieldCrypto,
    private readonly accounts: AccountsService,
  ) {}

  async get(ctx: HouseholdContext, accountId: string): Promise<AccountValuation> {
    return this.scope.run(ctx, async (tx) => {
      const level = (await accessLevels(tx)).get(accountId);
      if (!level) throw problems.notFound();
      const [a] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
      if (!a) throw problems.notFound();
      const detail = level !== 'balance_only';
      const providerOn = Boolean(await readStoredValuationsValue(tx));
      return {
        trendBps: a.valueTrendBps,
        address:
          level === 'owner' && a.addressEnc
            ? await this.crypto.decrypt(this.#context(ctx, accountId), a.addressEnc)
            : null,
        canEstimate: providerOn && a.type === 'property' && a.connectionId === null,
        estimate:
          detail && a.estimateMinor !== null && a.estimateAt && a.estimateProvider
            ? {
                valueMinor: a.estimateMinor,
                lowMinor: a.estimateLowMinor,
                highMinor: a.estimateHighMinor,
                provider: a.estimateProvider,
                at: a.estimateAt.toISOString(),
              }
            : null,
        estimateStatus: detail ? (a.estimateStatus as AccountValuation['estimateStatus']) : null,
        nextCheckAt: detail && providerOn ? (a.estimateDueAt?.toISOString() ?? null) : null,
      };
    });
  }

  /** Owners set the trend, and a home's address (a new address is asked about soon). */
  async set(ctx: HouseholdContext, accountId: string, input: SetValuation): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      const a = await this.#own(tx, accountId);
      const changes: Partial<typeof accounts.$inferInsert> = {};
      if (input.trendBps !== undefined) changes.valueTrendBps = input.trendBps;
      if (input.address !== undefined) {
        if (a.type !== 'property') {
          throw new Problem(422, 'not_a_home', 'Only a home has an address to value');
        }
        Object.assign(changes, {
          addressEnc: input.address
            ? await this.crypto.encrypt(this.#context(ctx, accountId), input.address)
            : null,
          estimateMinor: null,
          estimateLowMinor: null,
          estimateHighMinor: null,
          estimateProvider: null,
          estimateAt: null,
          estimateStatus: null,
          estimateDueAt: input.address ? new Date() : null,
        });
      }
      if (Object.keys(changes).length === 0) return;
      await tx
        .update(accounts)
        .set({ ...changes, updatedAt: new Date() })
        .where(eq(accounts.id, accountId));
      if (input.trendBps !== undefined) await recomputeBalances(tx, accountId);
      await activity.record({
        action: 'account.valuation_set',
        targetType: 'account',
        targetId: accountId,
        accountId,
        // Never the address itself.
        metadata: {
          ...(input.trendBps !== undefined ? { trendBps: input.trendBps } : {}),
          ...(input.address !== undefined ? { address: input.address ? 'set' : 'removed' } : {}),
        },
      });
    });
  }

  /** Asks the provider again with the worker's next look, at most once a day. */
  async check(ctx: HouseholdContext, accountId: string): Promise<void> {
    await this.scope.run(ctx, async (tx) => {
      const a = await this.#own(tx, accountId);
      if (!a.addressEnc) throw new Problem(422, 'no_address', 'Add its address first');
      if (!(await readStoredValuationsValue(tx))) {
        throw new Problem(409, 'no_provider', 'This server doesn’t estimate home values');
      }
      if (a.estimateAt && Date.now() - a.estimateAt.getTime() < 86_400_000) {
        throw new Problem(
          429,
          'checked_recently',
          'Checked in the last day',
          'Estimates change slowly; it’s checked again about once a month.',
        );
      }
      await tx
        .update(accounts)
        .set({ estimateDueAt: new Date() })
        .where(eq(accounts.id, accountId));
    });
  }

  /** Owners take the estimate as today's value (a value set by hand, as any other). */
  async useEstimate(ctx: HouseholdContext, accountId: string): Promise<void> {
    const { today, minor } = await this.scope.run(ctx, async (tx) => {
      const a = await this.#own(tx, accountId);
      if (a.estimateMinor === null)
        throw new Problem(409, 'no_estimate', 'There’s no estimate yet');
      const [h] = await tx
        .select({ timezone: households.timezone })
        .from(households)
        .where(eq(households.id, ctx.householdId));
      return { today: todayIn(h!.timezone), minor: a.estimateMinor };
    });
    await this.accounts.setBalance(ctx, accountId, today, { amountMinor: minor });
  }

  async #own(tx: Executor, accountId: string) {
    const level = (await accessLevels(tx)).get(accountId);
    if (level !== 'owner') {
      throw level
        ? problems.forbidden('Only the account’s owners can do this.')
        : problems.notFound();
    }
    const [a] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
    if (!a) throw problems.notFound();
    if (a.balanceMode !== 'value' || a.connectionId !== null || a.historyCopyId !== null) {
      throw notValuedByHand();
    }
    return a;
  }

  #context(ctx: HouseholdContext, accountId: string): HouseholdFieldContext {
    return {
      householdId: ctx.householdId,
      table: 'accounts',
      column: 'address_enc',
      rowId: accountId,
    };
  }
}
