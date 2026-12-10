// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type ValuationsStatus,
  valuationsStatusSchema,
  type SetValuations,
  setValuationsSchema,
} from '@fiscus/shared';
import { Body, Controller, Delete, Get, HttpCode, Put, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthContext } from '../auth/auth-context.js';
import { Auth, RequireInstanceAdmin, RequireRecentAuth } from '../auth/decorators.js';
import { problems } from '../common/problem.js';
import { ZodPipe } from '../common/zod-pipe.js';
import { InstanceSettingsService } from './instance-settings.service.js';

/**
 * Server → Home values (#152, investments walkthrough I15, ADR 0004): the provider the worker asks
 * for an estimate of each home with an address. None by default: homes are valued by hand. Its
 * key is write-only.
 */
@Controller('api/v1/admin/valuations')
@RequireInstanceAdmin()
export class AdminValuationsController {
  constructor(private readonly settings: InstanceSettingsService) {}

  @Get()
  async get(@Auth() auth: AuthContext): Promise<{ data: ValuationsStatus }> {
    return {
      data: valuationsStatusSchema.parse(await this.settings.valuationsStatus(auth.user.id)),
    };
  }

  @Put()
  @RequireRecentAuth()
  async set(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(setValuationsSchema)) body: SetValuations,
    @Req() req: FastifyRequest,
  ): Promise<{ data: ValuationsStatus }> {
    await this.settings.setValuations(auth.user.id, body, req.ip);
    return {
      data: valuationsStatusSchema.parse(await this.settings.valuationsStatus(auth.user.id)),
    };
  }

  @Delete()
  @RequireRecentAuth()
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Req() req: FastifyRequest): Promise<void> {
    if (!(await this.settings.removeValuations(auth.user.id, req.ip))) throw problems.notFound();
  }
}
