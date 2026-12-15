// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type AllocationTarget,
  allocationTargetSchema,
  type CreateInvestmentTransaction,
  createInvestmentTransactionSchema,
  type ImportStatement,
  importStatementSchema,
  type InvestmentPerformance,
  type InvestmentPerformanceQuery,
  investmentPerformanceQuerySchema,
  type InvestmentsOverview,
  type InvestmentTransaction,
  lensSchema,
  type SecuritySuggestion,
  type SetClassification,
  setClassificationSchema,
  type StatementImport,
  securitySearchQuerySchema,
  type SetSecurityPrice,
  setSecurityPriceSchema,
  type UpdateHoldings,
  updateHoldingsSchema,
} from '@fiscus/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
} from '../households/household-context.js';
import { InvestmentsService } from './investments.service.js';
import { SymbolSearchService } from './symbol-search.service.js';

/** Investments, step 1 (#87, #142): what you can see, and trades entered by hand. */
@Controller('api/v1/households/:householdId')
@UseGuards(HouseholdGuard)
export class InvestmentsController {
  constructor(
    private readonly investments: InvestmentsService,
    private readonly symbols: SymbolSearchService,
  ) {}

  /** Tickers to suggest while one is typed (#142). */
  @Get('securities/search')
  async searchSecurities(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(securitySearchQuerySchema)) query: { q: string },
  ): Promise<{ data: SecuritySuggestion[] }> {
    return { data: await this.symbols.search(ctx, query.q) };
  }

  @Get('investments')
  async overview(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(z.object({ lens: lensSchema.default('all') })))
    q: { lens: z.infer<typeof lensSchema> },
  ): Promise<{ data: InvestmentsOverview }> {
    return { data: await this.investments.overview(ctx, q.lens) };
  }

  /** The household's target mix of asset classes (#148, I7); null clears it. */
  @Put('investments/target')
  @HttpCode(204)
  async setTarget(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(allocationTargetSchema)) body: { target: AllocationTarget | null },
  ): Promise<void> {
    await this.investments.setTarget(ctx, body.target);
  }

  /** How the investment accounts in view did over a range (#144), or one of them. */
  @Get('investments/performance')
  async performance(
    @Household() ctx: HouseholdContext,
    @Query(new ZodPipe(investmentPerformanceQuerySchema)) query: InvestmentPerformanceQuery,
  ): Promise<{ data: InvestmentPerformance }> {
    return { data: await this.investments.performance(ctx, query) };
  }

  @Get('accounts/:accountId/investment-transactions')
  async list(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
  ): Promise<{ data: InvestmentTransaction[] }> {
    return { data: await this.investments.transactions(ctx, accountId) };
  }

  @Post('accounts/:accountId/investment-transactions')
  async add(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Body(new ZodPipe(createInvestmentTransactionSchema)) body: CreateInvestmentTransaction,
  ): Promise<{ data: InvestmentTransaction }> {
    return { data: await this.investments.add(ctx, accountId, body) };
  }

  /** What an account entered by hand holds now, as copied from the brokerage (#142). */
  @Put('accounts/:accountId/holdings')
  async updateHoldings(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Body(new ZodPipe(updateHoldingsSchema)) body: UpdateHoldings,
  ): Promise<{ data: { transfers: number } }> {
    return { data: await this.investments.updateHoldings(ctx, accountId, body) };
  }

  /**
   * One account of a brokerage's statement, read in the browser, into an account entered by
   * hand (#142). `dryRun=true` says what it would do and changes nothing: the preview.
   */
  @Post('accounts/:accountId/statement')
  async importStatement(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Query(new ZodPipe(z.object({ dryRun: z.enum(['true', 'false']).default('false') })))
    q: { dryRun: 'true' | 'false' },
    @Body(new ZodPipe(importStatementSchema)) body: ImportStatement,
  ): Promise<{ data: StatementImport }> {
    return {
      data: await this.investments.importStatement(ctx, accountId, body, q.dryRun === 'true'),
    };
  }

  @Delete('accounts/:accountId/investment-transactions/:id')
  @HttpCode(204)
  async remove(
    @Household() ctx: HouseholdContext,
    @Param('accountId', UuidPipe) accountId: string,
    @Param('id', UuidPipe) id: string,
  ): Promise<void> {
    await this.investments.remove(ctx, accountId, id);
  }

  /** The household's asset class and sector for a security (#145, I7). */
  @Put('securities/:securityId/classification')
  @HttpCode(204)
  async setClassification(
    @Household() ctx: HouseholdContext,
    @Param('securityId', UuidPipe) securityId: string,
    @Body(new ZodPipe(setClassificationSchema)) body: SetClassification,
  ): Promise<void> {
    await this.investments.setClassification(ctx, securityId, body);
  }

  /** A price set by hand (#143, I16); it wins until it's replaced or cleared. */
  @Put('securities/:securityId/price')
  @HttpCode(204)
  async setPrice(
    @Household() ctx: HouseholdContext,
    @Param('securityId', UuidPipe) securityId: string,
    @Body(new ZodPipe(setSecurityPriceSchema)) body: SetSecurityPrice,
  ): Promise<void> {
    await this.investments.setPrice(ctx, securityId, body);
  }

  @Delete('securities/:securityId/price')
  @HttpCode(204)
  async clearPrice(
    @Household() ctx: HouseholdContext,
    @Param('securityId', UuidPipe) securityId: string,
  ): Promise<void> {
    await this.investments.setPrice(ctx, securityId, null);
  }
}
