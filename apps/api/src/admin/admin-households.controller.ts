// SPDX-License-Identifier: AGPL-3.0-or-later
import { type AdminHousehold, type GrantOwnership, grantOwnershipSchema } from '@fiscus/shared';
import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthContext } from '../auth/auth-context.js';
import { Auth, RequireInstanceAdmin, RequireRecentAuth } from '../auth/decorators.js';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import { AdminHouseholdsService } from './admin-households.service.js';

/** Households (ADM-03) and admin ownership recovery (ADM-04, #268): instance admins only. */
@Controller('api/v1/admin/households')
@RequireInstanceAdmin()
export class AdminHouseholdsController {
  constructor(private readonly households: AdminHouseholdsService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<{ data: AdminHousehold[] }> {
    return { data: await this.households.list(auth.user.id) };
  }

  /** A reason is required, and every member is told (ADM-04). Only with the setting on. */
  @Post(':householdId/ownership-grants')
  @RequireRecentAuth()
  async grant(
    @Auth() auth: AuthContext,
    @Param('householdId', UuidPipe) householdId: string,
    @Body(new ZodPipe(grantOwnershipSchema)) body: GrantOwnership,
    @Req() req: FastifyRequest,
  ): Promise<{ data: { grantId: string } }> {
    return {
      data: await this.households.grant(
        auth.user.id,
        householdId,
        body.memberId,
        body.reason,
        req.ip,
      ),
    };
  }
}
