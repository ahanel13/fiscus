// SPDX-License-Identifier: AGPL-3.0-or-later
import { etagFor, parseIfMatch } from '@fiscus/domain';
import {
  type Account,
  type AccountLayout,
  accountLayoutSchema,
  type AccountValuation,
  accountsQuerySchema,
  type BalancePoint,
  createAccountSchema,
  balancesQuerySchema,
  isoDateSchema,
  makeJointSchema,
  type NetWorth,
  netWorthQuerySchema,
  type NetWorthReport,
  netWorthReportQuerySchema,
  setBalanceSchema,
  setOwnersSchema,
  type SetValuation,
  setValuationSchema,
  updateAccountSchema,
} from '@fiscus/shared';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { Problem } from '../common/problem.js';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
  HouseholdRoles,
} from '../households/household-context.js';
import { AccountLayoutService } from './account-layout.service.js';
import { AccountsService } from './accounts.service.js';
import { NetWorthReportService } from './net-worth-report.service.js';
import { ValuationService } from './valuation.service.js';

/**
 * Accounts, ownership, visibility, and balances (permissions §4.2). Accounts a member can't see
 * answer 404; visible accounts they may not change answer 403.
 */
@Controller('api/v1/households/:householdId')
@UseGuards(HouseholdGuard)
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly layout: AccountLayoutService,
    private readonly valuations: ValuationService,
    private readonly netWorthReports: NetWorthReportService,
  ) {}

  /** A home or car valued by hand (#152): its trend, a home's address and estimate. */
  @Get('accounts/:accountId/valuation')
  async valuation(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
  ): Promise<{ data: AccountValuation }> {
    return { data: await this.valuations.get(ctx, accountId) };
  }

  @Put('accounts/:accountId/valuation')
  @HttpCode(204)
  async setValuation(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Body(new ZodPipe(setValuationSchema)) body: SetValuation,
  ): Promise<void> {
    await this.valuations.set(ctx, accountId, body);
  }

  /** Ask the home value provider again, with the worker's next look. */
  @Post('accounts/:accountId/valuation/check')
  @HttpCode(204)
  async checkValuation(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
  ): Promise<void> {
    await this.valuations.check(ctx, accountId);
  }

  /** Take the estimate as today's value. */
  @Post('accounts/:accountId/valuation/use-estimate')
  @HttpCode(204)
  async useEstimate(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
  ): Promise<void> {
    await this.valuations.useEstimate(ctx, accountId);
  }

  /** ACC-12: your own arrangement of the accounts list: groups and order, for accounts you see. */
  @Get('account-layout')
  async getLayout(@Household() ctx: HouseholdContext): Promise<{ data: AccountLayout }> {
    return { data: await this.layout.get(ctx) };
  }

  /** ACC-12: replaces your arrangement. Anyone in the household arranges their own, viewers too. */
  @Put('account-layout')
  async setLayout(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(accountLayoutSchema)) body: z.infer<typeof accountLayoutSchema>,
  ): Promise<{ data: AccountLayout }> {
    return { data: await this.layout.set(ctx, body) };
  }

  /** ACC-05: every visible account, narrowed by the lens. */
  @Get('accounts')
  async list(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(accountsQuerySchema)) query: z.infer<typeof accountsQuerySchema>,
  ): Promise<{ data: Account[]; meta: { scope: 'visible_to_you' } }> {
    return {
      data: await this.accounts.list(
        ctx,
        query.lens,
        query.include,
        // A range or a from/to asks for each account's change over it.
        query.range || query.from || query.to ? query : undefined,
      ),
      meta: { scope: 'visible_to_you' },
    };
  }

  /** ACC-04: owners and members add manual accounts; viewers can't own accounts. */
  @Post('accounts')
  @HouseholdRoles('owner', 'member')
  async create(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createAccountSchema)) body: z.infer<typeof createAccountSchema>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: Account }> {
    const account = await this.accounts.create(ctx, body);
    void reply.status(201).header('etag', etagFor(account.version));
    return { data: account };
  }

  @Get('accounts/:accountId')
  async get(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: Account }> {
    const account = await this.accounts.get(ctx, accountId);
    void reply.header('etag', etagFor(account.version));
    return { data: account };
  }

  /** ACC-06/07/11: owners edit. Requires If-Match (first save wins, per field). */
  @Patch('accounts/:accountId')
  async update(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(updateAccountSchema)) body: z.infer<typeof updateAccountSchema>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ data: Account }> {
    const baseVersion = parseIfMatch(ifMatch);
    if (baseVersion === undefined) {
      throw new Problem(
        428,
        'precondition_required',
        'Send If-Match with the version you edited',
        'Use the ETag from GET, e.g. If-Match: "v3".',
      );
    }
    const account = await this.accounts.update(ctx, accountId, baseVersion, body);
    void reply.header('etag', etagFor(account.version));
    return { data: account };
  }

  /** ACC-08: owners replace the owner set. You can remove only yourself. */
  @Put('accounts/:accountId/owners')
  @HttpCode(204)
  async setOwners(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Body(new ZodPipe(setOwnersSchema)) body: z.infer<typeof setOwnersSchema>,
  ): Promise<void> {
    await this.accounts.setOwners(ctx, accountId, body.owners, body.from);
  }

  /** ACC-08: every account you own becomes joint for all members, with full visibility. */
  @Post('accounts/make-joint')
  @HttpCode(200)
  async makeJoint(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(makeJointSchema.optional()))
    body: z.infer<typeof makeJointSchema> | undefined,
  ): Promise<{ data: { changed: number } }> {
    return { data: await this.accounts.makeJoint(ctx, body?.from) };
  }

  /** ACC-09: close or reopen (history is kept). */
  @Post('accounts/:accountId/close')
  @HttpCode(204)
  async close(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
  ): Promise<void> {
    await this.accounts.setClosed(ctx, accountId, true);
  }

  @Post('accounts/:accountId/reopen')
  @HttpCode(204)
  async reopen(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
  ): Promise<void> {
    await this.accounts.setClosed(ctx, accountId, false);
  }

  @Get('accounts/:accountId/balances')
  async balances(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Query(new ZodPipe(balancesQuerySchema)) window: z.infer<typeof balancesQuerySchema>,
  ): Promise<{ data: BalancePoint[] }> {
    return { data: await this.accounts.balances(ctx, accountId, window) };
  }

  /** Owners set a day's balance (manual accounts, or an anchor for transaction-tracked ones). */
  @Put('accounts/:accountId/balances/:date')
  async setBalance(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Param('date', new ZodPipe(isoDateSchema)) date: string,
    @Body(new ZodPipe(setBalanceSchema)) body: z.infer<typeof setBalanceSchema>,
  ): Promise<{ data: BalancePoint }> {
    return { data: await this.accounts.setBalance(ctx, accountId, date, body) };
  }

  /** The net worth report: each account at the end of every period. */
  @Get('net-worth/report')
  async netWorthReport(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(netWorthReportQuerySchema)) query: z.infer<typeof netWorthReportQuerySchema>,
  ): Promise<{ data: NetWorthReport; meta: { scope: 'visible_to_you' } }> {
    return { data: await this.netWorthReports.get(ctx, query), meta: { scope: 'visible_to_you' } };
  }

  /** Net worth "visible to you" (F3): never includes accounts hidden from the caller. */
  @Get('net-worth')
  async netWorth(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(netWorthQuerySchema)) query: z.infer<typeof netWorthQuerySchema>,
  ): Promise<{ data: NetWorth; meta: { scope: 'visible_to_you' } }> {
    return {
      data: await this.accounts.netWorth(ctx, query.lens, query),
      meta: { scope: 'visible_to_you' },
    };
  }
}
