// SPDX-License-Identifier: AGPL-3.0-or-later
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { bytea, id } from '../columns.js';
import { householdMembers, households } from './households.js';
import { users } from './identity.js';

// Personal access tokens (#26, permissions TOK-01–03, assistant walkthrough A3): for an MCP client
// or a script, acting as one member in one household. Only a hash of the token is kept. A token
// is found by that hash through fiscus_resolve_access_token() (migration 0129), before there's a
// household context; row-level security shows a member their own, and owners every member's.

/** `read`: the read tools. `write`: those and the tools that change things. */
export const accessTokenScope = pgEnum('access_token_scope', ['read', 'write']);

export const accessTokens = pgTable(
  'access_tokens',
  {
    id: id(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    /** The member's login: a token stops working if the membership's login changes. */
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    scope: accessTokenScope().notNull(),
    /** SHA-256 of the whole token. The token itself is shown once and never stored. */
    tokenHash: bytea('token_hash').notNull(),
    /** Its first characters (`fsc_AbC1`), to tell tokens apart in a list. */
    prefix: text().notNull(),
    /** Null: never. */
    expiresAt: timestamp({ withTimezone: true }),
    /** To the minute, so using a token doesn't write on every call. */
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    revokedByMemberId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('access_tokens_hash').on(t.tokenHash),
    index().on(t.householdId, t.memberId),
    foreignKey({
      columns: [t.householdId, t.memberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.householdId, t.revokedByMemberId],
      foreignColumns: [householdMembers.householdId, householdMembers.id],
    }),
    check('access_tokens_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 60`),
    check(
      'access_tokens_revoked',
      sql`(${t.revokedAt} IS NULL) = (${t.revokedByMemberId} IS NULL)`,
    ),
  ],
);
