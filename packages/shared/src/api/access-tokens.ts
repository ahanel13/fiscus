// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod';

// Personal access tokens (#26, permissions TOK-01–03, assistant walkthrough A3): for an MCP client
// or a script, acting as you in one household. Shown once; only a hash is kept.

export const ACCESS_TOKEN_SCOPES = ['read', 'write'] as const;
export type AccessTokenScope = (typeof ACCESS_TOKEN_SCOPES)[number];

/** Days until it expires; null never. */
export const ACCESS_TOKEN_EXPIRIES = [30, 90, 365] as const;

/** POST …/access-tokens. */
export const createAccessTokenSchema = z.object({
  name: z.string().trim().min(1).max(60),
  scope: z.enum(ACCESS_TOKEN_SCOPES),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).default(90),
});
export type CreateAccessToken = z.input<typeof createAccessTokenSchema>;

export interface AccessToken {
  id: string;
  name: string;
  scope: AccessTokenScope;
  /** Its first characters, to tell it apart. */
  prefix: string;
  /** Whose it is; owners see every member's (TOK-02). */
  memberId: string;
  mine: boolean;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}

/** The new token, its value shown this once. */
export interface CreatedAccessToken extends AccessToken {
  token: string;
}

/** Where an MCP client connects: the api's own address plus this path. */
export const MCP_PATH = '/api/v1/mcp';
