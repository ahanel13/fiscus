// SPDX-License-Identifier: AGPL-3.0-or-later
import { accessTokens } from '@fiscus/db';
import type { AccessToken, CreateAccessToken, CreatedAccessToken } from '@fiscus/shared';
import { createAccessTokenSchema } from '@fiscus/shared';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { randomToken, sha256 } from '../auth/tokens.js';
import { problems } from '../common/problem.js';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';

// Personal access tokens (#26, TOK-01–02, assistant walkthrough A3). Shown once; only the hash is
// kept. Row-level security shows you yours, and an owner everyone's (migration 0129).

/** Recognizable in a leak: `fsc_` and 43 url-safe characters. */
export const TOKEN_PREFIX = 'fsc_';

const present = (ctx: HouseholdContext, r: typeof accessTokens.$inferSelect): AccessToken => ({
  id: r.id,
  name: r.name,
  scope: r.scope,
  prefix: r.prefix,
  memberId: r.memberId,
  mine: r.memberId === ctx.memberId,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt?.toISOString() ?? null,
  lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
});

@Injectable()
export class AccessTokensService {
  constructor(private readonly scope: HouseholdScope) {}

  /** Live tokens: yours, and every member's for an owner. */
  async list(ctx: HouseholdContext): Promise<AccessToken[]> {
    return this.scope.run(ctx, async (tx) => {
      const rows = await tx
        .select()
        .from(accessTokens)
        .where(isNull(accessTokens.revokedAt))
        .orderBy(desc(accessTokens.createdAt));
      const now = Date.now();
      return rows
        .filter((r) => !r.expiresAt || r.expiresAt.getTime() > now)
        .map((r) => present(ctx, r));
    });
  }

  async create(ctx: HouseholdContext, input: CreateAccessToken): Promise<CreatedAccessToken> {
    const body = createAccessTokenSchema.parse(input);
    if (body.scope === 'write' && ctx.role === 'viewer') {
      throw problems.forbidden('A viewer’s token can read, not change things.');
    }
    const token = `${TOKEN_PREFIX}${randomToken()}`;
    return this.scope.run(ctx, async (tx, activity) => {
      const [row] = await tx
        .insert(accessTokens)
        .values({
          id: uuidv7(),
          householdId: ctx.householdId,
          memberId: ctx.memberId,
          userId: ctx.userId,
          name: body.name,
          scope: body.scope,
          tokenHash: sha256(token),
          prefix: token.slice(0, TOKEN_PREFIX.length + 4),
          expiresAt:
            body.expiresInDays === null
              ? null
              : new Date(Date.now() + body.expiresInDays * 86_400_000),
        })
        .returning();
      await activity.record({
        action: 'access_token.created',
        targetType: 'access_token',
        targetId: row!.id,
        metadata: { scope: body.scope, expiresInDays: body.expiresInDays },
      });
      return { ...present(ctx, row!), token };
    });
  }

  /** Yours, or as an owner anyone's: it stops working at once. */
  async revoke(ctx: HouseholdContext, id: string): Promise<void> {
    await this.scope.run(ctx, async (tx, activity) => {
      const [row] = await tx
        .update(accessTokens)
        .set({ revokedAt: new Date(), revokedByMemberId: ctx.memberId })
        .where(and(eq(accessTokens.id, id), isNull(accessTokens.revokedAt)))
        .returning({ id: accessTokens.id, memberId: accessTokens.memberId });
      if (!row) throw problems.notFound();
      await activity.record({
        action: 'access_token.revoked',
        targetType: 'access_token',
        targetId: row.id,
        metadata: { ownToken: row.memberId === ctx.memberId },
      });
    });
  }
}
