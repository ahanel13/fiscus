// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type PricesStatus,
  pricesStatusSchema,
  type SetPrices,
  setPricesSchema,
} from '@fiscus/shared';
import { Body, Controller, Delete, Get, HttpCode, Put, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthContext } from '../auth/auth-context.js';
import { Auth, RequireInstanceAdmin, RequireRecentAuth } from '../auth/decorators.js';
import { problems } from '../common/problem.js';
import { ZodPipe } from '../common/zod-pipe.js';
import { InstanceSettingsService } from './instance-settings.service.js';

/**
 * Server → Prices (#143, investments walkthrough I16, ADR 0004; ADM-05): the provider the worker
 * fetches daily closes from. None by default: prices are entered by hand. Its key is write-only.
 */
@Controller('api/v1/admin/prices')
@RequireInstanceAdmin()
export class AdminPricesController {
  constructor(private readonly settings: InstanceSettingsService) {}

  @Get()
  async get(@Auth() auth: AuthContext): Promise<{ data: PricesStatus }> {
    return { data: pricesStatusSchema.parse(await this.settings.pricesStatus(auth.user.id)) };
  }

  @Put()
  @RequireRecentAuth()
  async set(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(setPricesSchema)) body: SetPrices,
    @Req() req: FastifyRequest,
  ): Promise<{ data: PricesStatus }> {
    await this.settings.setPrices(auth.user.id, body, req.ip);
    return { data: pricesStatusSchema.parse(await this.settings.pricesStatus(auth.user.id)) };
  }

  @Delete()
  @RequireRecentAuth()
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Req() req: FastifyRequest): Promise<void> {
    if (!(await this.settings.removePrices(auth.user.id, req.ip))) throw problems.notFound();
  }
}
