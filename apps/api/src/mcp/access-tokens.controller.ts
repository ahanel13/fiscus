// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type AccessToken,
  type CreateAccessToken,
  createAccessTokenSchema,
  type CreatedAccessToken,
} from '@fiscus/shared';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { UuidPipe } from '../common/uuid-pipe.js';
import { ZodPipe } from '../common/zod-pipe.js';
import {
  Household,
  type HouseholdContext,
  HouseholdGuard,
} from '../households/household-context.js';
import { AccessTokensService } from './access-tokens.service.js';

/** TOK-01–02 (#26): your access tokens in a household; an owner sees and revokes everyone’s. */
@Controller('api/v1/households/:householdId/access-tokens')
@UseGuards(HouseholdGuard)
export class AccessTokensController {
  constructor(private readonly tokens: AccessTokensService) {}

  @Get()
  async list(@Household() ctx: HouseholdContext): Promise<{ data: AccessToken[] }> {
    return { data: await this.tokens.list(ctx) };
  }

  /** The token is in this response only. */
  @Post()
  async create(
    @Household() ctx: HouseholdContext,
    @Body(new ZodPipe(createAccessTokenSchema)) body: CreateAccessToken,
  ): Promise<{ data: CreatedAccessToken }> {
    return { data: await this.tokens.create(ctx, body) };
  }

  @Delete(':tokenId')
  @HttpCode(204)
  async revoke(
    @Household() ctx: HouseholdContext,
    @Param('tokenId', UuidPipe) tokenId: string,
  ): Promise<void> {
    await this.tokens.revoke(ctx, tokenId);
  }
}
