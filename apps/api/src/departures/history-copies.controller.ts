// SPDX-License-Identifier: AGPL-3.0-or-later
import type { HistoryCopy } from '@fiscus/shared';
import { Controller, Delete, Get, HttpCode, Param, UseGuards } from '@nestjs/common';
import { RequireRecentAuth } from '../auth/decorators.js';
import { UuidPipe } from '../common/uuid-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
} from '../households/household-context.js';
import { HistoryCopiesService } from './history-copies.service.js';

/**
 * The read-only copies you took from households you left (#257, D38, HH-21). Only yours, and
 * nobody can change them; you can delete one whole.
 */
@Controller('api/v1/households/:householdId/history-copies')
@UseGuards(HouseholdGuard)
export class HistoryCopiesController {
  constructor(private readonly copies: HistoryCopiesService) {}

  @Get()
  async list(@Household() ctx: HouseholdContext): Promise<{ data: HistoryCopy[] }> {
    return { data: await this.copies.list(ctx) };
  }

  /** Deletes the copy and its accounts, after a recent sign-in: it can't be taken again. */
  @Delete(':copyId')
  @HttpCode(204)
  @RequireRecentAuth()
  async remove(
    @Household() ctx: HouseholdContext,
    @Param('copyId', UuidPipe) copyId: string,
  ): Promise<void> {
    await this.copies.remove(ctx, copyId);
  }
}
