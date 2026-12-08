// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type MemberMove,
  type MoveOutPreview,
  type RemovalPreview,
  type StartMoveOut,
  startMoveOutSchema,
} from '@fiscus/shared';
import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import type { AuthContext } from '../auth/auth-context.js';
import { Auth, RequireRecentAuth } from '../auth/decorators.js';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
  HouseholdRoles,
} from '../households/household-context.js';
import { MoveOutService } from './move-out.service.js';

/**
 * HH-20 (#253, ADR 0012 step 3): moving out into a household of your own, with your history.
 * Anyone with a login can, whatever their role: nobody can stop it.
 */
@Controller('api/v1/households/:householdId')
@UseGuards(HouseholdGuard)
export class MoveOutController {
  constructor(private readonly moveOut: MoveOutService) {}

  /** What would move, stay and be copied. */
  @Get('move-out/preview')
  async preview(@Household() ctx: HouseholdContext): Promise<{ data: MoveOutPreview }> {
    return { data: await this.moveOut.preview(ctx) };
  }

  /** Starts it, after a recent sign-in: the new household, then the worker moves your data. */
  @Post('move-out')
  @RequireRecentAuth()
  async start(
    @Household() ctx: HouseholdContext,
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(startMoveOutSchema)) body: StartMoveOut,
  ): Promise<{ data: { householdId: string; moveId: string } }> {
    return { data: await this.moveOut.start(ctx, auth.user, body) };
  }

  /** HH-04 (#266): what removing someone would do, as you see it. Owners only. */
  @Get('members/:memberId/removal-preview')
  @HouseholdRoles('owner')
  async removalPreview(
    @Household() ctx: HouseholdContext,
    @Param('memberId', UuidPipe) memberId: string,
  ): Promise<{ data: RemovalPreview }> {
    return { data: await this.moveOut.removalPreview(ctx, memberId) };
  }

  /**
   * HH-04 (#266): removes someone after a recent sign-in, with their departure package: a household
   * of their own with what's theirs, and a read-only copy of what they could see.
   */
  @Post('members/:memberId/removal')
  @HouseholdRoles('owner')
  @RequireRecentAuth()
  async remove(
    @Household() ctx: HouseholdContext,
    @Param('memberId', UuidPipe) memberId: string,
  ): Promise<{ data: { moveId: string } }> {
    return { data: await this.moveOut.remove(ctx, memberId) };
  }

  /** In the new household: how the move into it is going. */
  @Get('move-in')
  async moveIn(@Household() ctx: HouseholdContext): Promise<{ data: MemberMove }> {
    return { data: await this.moveOut.moveIn(ctx) };
  }
}
