// SPDX-License-Identifier: AGPL-3.0-or-later
import 'reflect-metadata';
import {
  instancePlaidConfigOrExit,
  instanceSimpleFinConfig,
  plaidProviderSource,
  plaidStatus,
  plaidWebhookStatus,
  plaidWebhookUrl,
  ProviderRegistry,
  SimpleFinProvider,
} from '@fiscus/aggregation';
import { envKeyProvider, FieldCrypto, masterKeysOrExit } from '@fiscus/crypto';
import { createDb, HouseholdKeyStore, pingDatabase } from '@fiscus/db';
import { exitOnUnhandled, loadEnvOrExit, toNestLogLevels } from '@fiscus/env';
import { GotifyChannel, mailConfigOrExit, NtfyChannel, WebhookChannel } from '@fiscus/notify';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import workerEnv from './env.js';
import { startHealthServer } from './health-server.js';
import { MailSource } from './notify/mail-source.js';
import { Runner } from './runner/runner.js';
import { WorkerModule } from './worker.module.js';

const env = loadEnvOrExit(workerEnv);
// Without values: Node's own report prints the whole error (#308).
exitOnUnhandled((message) => new Logger('Process').fatal(message));
// Fail at startup, not at the first job, if the key is unusable: jobs decrypt connection secrets.
const master = await masterKeysOrExit(envKeyProvider(env), (message) =>
  new Logger('Keys').fatal(message),
);
// Some of the Plaid keys but not all stops the worker, naming the missing ones (#82).
const plaidLogger = new Logger('Plaid');
const plaid = instancePlaidConfigOrExit(env, {
  warn: (message) => plaidLogger.warn(message),
  fatal: (message) => plaidLogger.fatal(message),
});
const webhookUrl = plaidWebhookUrl(env);
const db = createDb(env.DATABASE_URL, { max: 5 });
const crypto = new FieldCrypto(new HouseholdKeyStore(db.db, master), master);
// The adapters this worker has. Plaid serves each connection with the keys it was made with
// (#82): the server's, or its household's own set (#83), read for each job. Without the server's
// keys, or with the household's gone, its jobs fail as provider_unavailable or
// household_keys_unavailable and back off; made with another client id or environment, as
// credentials_changed. A first sync after Plaid's history
// arrives can be slow (TXN-024), hence the longer request timeout.
// SimpleFIN (#91) reads one access URL per connection, only on the Bridge's hosts (threat model
// T28), and needs no keys of the server's.
const providers = new ProviderRegistry([
  plaidProviderSource(plaid, { timeoutMs: 120_000 }),
  new SimpleFinProvider(instanceSimpleFinConfig(env)),
]);

// Notification email (#125, D16): only with the server's mail settings. One without the other
// stops the worker, as Plaid's keys do.
const mail = mailConfigOrExit(env, (message) => new Logger('Mail').fatal(message));

const app = await NestFactory.createApplicationContext(
  WorkerModule.forRoot({
    db: db.db,
    crypto,
    providers,
    symbols: env.SYMBOL_DIRECTORY !== 'off',
    bankIcons: env.INSTITUTION_LOGOS !== 'off',
    options: {
      pollMs: env.SYNC_POLL_SECONDS * 1000,
      intervalHours: env.SYNC_INTERVAL_HOURS,
      // Webhooks (#84): Items are moved to this URL, or off webhooks when it's unset.
      ...(webhookUrl && { plaidWebhookUrl: webhookUrl }),
    },
    notify: {
      channels: {
        // SMTP_URL and MAIL_FROM, else the Server page's settings, read as they change.
        email: new MailSource(db.db, crypto, mail),
        ntfy: new NtfyChannel(),
        gotify: new GotifyChannel(),
        webhook: new WebhookChannel(),
      },
      options: { publicUrl: env.PUBLIC_URL ?? null },
      // The rules (#127) and the weekly recap (#128).
      rules: { publicUrl: env.PUBLIC_URL ?? null },
    },
  }),
  { logger: toNestLogLevels(env.LOG_LEVEL) },
);
const runner = app.get(Runner);
const health = startHealthServer(
  env.HEALTH_PORT,
  () => pingDatabase(db.pool),
  () => runner.status(),
);
const logger = new Logger('Worker');
logger.log(`Worker ready (health on :${env.HEALTH_PORT})`);
// Only whether, and which environment: never the keys.
plaidLogger.log(plaidStatus(plaid));
plaidLogger.log(plaidWebhookStatus(webhookUrl));
logger.log(
  mail
    ? 'Notification email: SMTP_URL'
    : 'Notification email: the Server page’s settings, when an admin sets them',
);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logger.log(`${signal} received, shutting down`);
    // The runner stops claiming, lets running jobs finish, and releases leases before the
    // database closes.
    void app
      .close()
      .finally(() => Promise.allSettled([health.close(), db.close()]))
      .then(() => process.exit(0));
  });
}
