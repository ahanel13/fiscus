// SPDX-License-Identifier: AGPL-3.0-or-later
import { plaidEnvVars, simpleFinEnvVars } from '@fiscus/aggregation';
import {
  encryptionKeyEnv,
  encryptionKeyVersionEnv,
  previousEncryptionKeyEnv,
  previousEncryptionKeyVersionEnv,
} from '@fiscus/crypto';
import { databaseUrl, defineEnv, logLevel, nodeEnv, port } from '@fiscus/env';
import { mailEnvVars } from '@fiscus/notify';
import { z } from 'zod';

export default defineEnv('worker', {
  NODE_ENV: nodeEnv,
  LOG_LEVEL: logLevel,
  HEALTH_PORT: { ...port(3001), description: 'Port for the worker health endpoints.' },
  DATABASE_URL: databaseUrl,
  APP_ENCRYPTION_KEY: encryptionKeyEnv,
  APP_ENCRYPTION_KEY_VERSION: encryptionKeyVersionEnv,
  APP_ENCRYPTION_KEY_PREVIOUS: previousEncryptionKeyEnv,
  APP_ENCRYPTION_KEY_PREVIOUS_VERSION: previousEncryptionKeyVersionEnv,
  // The server's own Plaid keys (ADR 0008, #82): all three or none, checked at startup.
  ...plaidEnvVars,
  // Where SimpleFIN access URLs may point (#91, threat model T28): the same as the api's.
  ...simpleFinEnvVars,
  // Notification emails (#125, D16): the same as the api's, which only uses them for the admin's
  // test.
  ...mailEnvVars,
  PUBLIC_URL: {
    schema: z.url().optional(),
    description:
      'Base URL people use to reach Fiscus. Used in links (invites, password resets, notifications).',
    example: 'http://localhost:8080',
  },
  INSTITUTION_LOGOS: {
    schema: z.enum(['sites', 'off']).default('sites'),
    description:
      "Logos for banks whose provider sends none (SimpleFIN): 'sites' fetches each bank's icon " +
      "once a month from the bank's own website, never through a third-party service, so the " +
      "bank learns only that this server asked. 'off' for a server that must not reach out; " +
      'those banks then show their initials.',
  },
  SYMBOL_DIRECTORY: {
    schema: z.enum(['nasdaq', 'off']).default('nasdaq'),
    description:
      "Where ticker suggestions come from: 'nasdaq' downloads Nasdaq's public list of US-listed " +
      "stocks and ETFs once a week (no key; nothing about anyone is sent). 'off' for a server " +
      'that must not reach out; suggestions then come from Finnhub, if set up, and your own.',
  },
  SYNC_INTERVAL_HOURS: {
    schema: z.coerce.number().int().min(1).max(24).optional(),
    description:
      "Hours between scheduled bank syncs, overriding the instance admin's setting (Server → Bank " +
      'connections). Leave empty to use that setting (default 4).',
  },
  SYNC_POLL_SECONDS: {
    schema: z.coerce.number().int().min(1).max(300).default(5),
    description: "Seconds between the worker's checks for connections that are due to sync.",
    example: '5',
  },
});
