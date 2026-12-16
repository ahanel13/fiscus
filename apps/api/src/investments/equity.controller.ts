// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type CreateGrant,
  createGrantSchema,
  type EquityGrant,
  type EquityOverview,
  type UpdateGrant,
  updateGrantSchema,
} from '@fiscus/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
} from '../households/household-context.js';
import { EquityService } from './equity.service.js';

/** Equity compensation (#149): grants, their vesting, and what's coming. */
@Controller('api/v1/households/:householdId/equity')
@UseGuards(HouseholdGuard)
export class EquityController {
  constructor(private readonly equity: EquityService) {}

  @Get()
  async overview(@Household() ctx: HouseholdContext): Promise<{ data: EquityOverview }> {
    return { data: await this.equity.overview(ctx) };
  }

  @Post()
  async create(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createGrantSchema)) body: CreateGrant,
  ): Promise<{ data: EquityGrant }> {
    return { data: await this.equity.create(ctx, body) };
  }

  @Patch(':grantId')
  async update(
    @Household() ctx: HouseholdContext,
    @Param('grantId', UuidPipe) grantId: string,
    @Body(new ZodPipe(updateGrantSchema)) body: UpdateGrant,
  ): Promise<{ data: EquityGrant }> {
    return { data: await this.equity.update(ctx, grantId, body) };
  }

  @Delete(':grantId')
  @HttpCode(204)
  async remove(
    @Household() ctx: HouseholdContext,
    @Param('grantId', UuidPipe) grantId: string,
  ): Promise<void> {
    await this.equity.remove(ctx, grantId);
  }
}
