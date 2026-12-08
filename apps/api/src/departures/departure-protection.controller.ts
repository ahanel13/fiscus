// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type DepartureProtection,
  type StartDepartureProtection,
  startDepartureProtectionSchema,
} from '@fiscus/shared';
import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
} from '../households/household-context.js';
import { DepartureProtectionService } from './departure-protection.service.js';

/**
 * HH-15 (#258, ADR 0012 §Departures item 3): departure protection. Everyone sees it; any adult
 * member turns it on, and agrees to end it.
 */
@Controller('api/v1/households/:householdId/departure-protection')
@UseGuards(HouseholdGuard)
export class DepartureProtectionController {
  constructor(private readonly protection: DepartureProtectionService) {}

  @Get()
  async current(@Household() ctx: HouseholdContext): Promise<{ data: DepartureProtection | null }> {
    return { data: await this.protection.current(ctx) };
  }

  @Post()
  async start(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(startDepartureProtectionSchema)) body: StartDepartureProtection,
  ): Promise<{ data: DepartureProtection }> {
    return { data: await this.protection.start(ctx, body) };
  }

  /** Agreeing to end it; once every adult has, it ends (data is null). */
  @Post('agree-to-end')
  async agree(@Household() ctx: HouseholdContext): Promise<{ data: DepartureProtection | null }> {
    return { data: await this.protection.agree(ctx) };
  }
}
