// SPDX-License-Identifier: AGPL-3.0-or-later
export {
  createDb,
  type CreateDbOptions,
  type Database,
  type DbHandle,
  type Executor,
} from './client.js';
export {
  appendActivity,
  canonical,
  foldLeaves,
  GENESIS_HASH,
  HASH_VERSION,
  householdProof,
  INSTANCE_SCOPE,
  PROOF_PAGE_SIZE,
  verifyChain,
  verifyHouseholdChain,
  type ActivityEntry,
  type ChainVerification,
  type HouseholdProof,
} from './activity.js';
export { readConnectionSecret, saveConnectionSecret } from './connection-secrets.js';
export {
  channelSecretContext,
  decryptChannelSecret,
  encryptChannelSecret,
  enqueueNotification,
  type NewNotification,
} from './notifications.js';
export {
  activePlaidKeySet,
  type PlaidKeySet,
  plaidKeySetUses,
  readPlaidKeySet,
  revokePlaidKeySet,
  savePlaidKeySet,
  shredPlaidKeySet,
} from './plaid-credentials.js';
export {
  findPlaidItem,
  PLAID_WEBHOOK_REFUSALS,
  plaidWebhookHealth,
  plaidWebhookKeySet,
  plaidWebhookPanel,
  type PlaidWebhookPanel,
  type PlaidWebhookRefusal,
  plaidWebhookMoves,
  queuePlaidWebhook,
  recordPlaidWebhook,
  unrelaxPlaidConnections,
  WEBHOOK_HEALTHY_NO_FAILURES_MS,
  WEBHOOK_HEALTHY_RECEIVED_MS,
  type PlaidWebhookHealth,
} from './plaid-webhooks.js';
export { setContext, systemContext, userContext, withContext, type DbContext } from './context.js';
export {
  encryptMailPassword,
  MAIL_SETTING_KEY,
  readStoredMail,
  readStoredMailValue,
  type StoredMail,
  type StoredMailValue,
} from './mail-settings.js';
export {
  encryptPriceKey,
  PRICE_PROVIDERS,
  PRICE_SETTING_KEY,
  type PriceProviderName,
  readStoredPrices,
  readStoredPricesValue,
  type StoredPrices,
  type StoredPricesValue,
} from './price-settings.js';
export {
  encryptValuationKey,
  readStoredValuations,
  readStoredValuationsValue,
  type StoredValuations,
  type StoredValuationsValue,
  VALUATION_PROVIDERS,
  VALUATION_SETTING_KEY,
  type ValuationProviderName,
} from './valuation-settings.js';
export { type StoredProvider } from './provider-settings.js';
export {
  MAINTENANCE_JOBS,
  runMaintenanceJob,
  startMaintenance,
  type MaintenanceJob,
  type MaintenanceRun,
  type MaintenanceSession,
} from './maintenance.js';
export { pingDatabase } from './health.js';
export { bytea, householdId, id, money, newId, timestamps, versioning } from './columns.js';
export {
  HouseholdKeyNotFoundError,
  HouseholdKeyStore,
  type HouseholdKeyStoreOptions,
  masterKeyUsage,
  rewrapHouseholdKeys,
  type RewrapResult,
} from './household-key-store.js';
export { MIGRATIONS_FOLDER, runMigrations, type MigrateOptions } from './migrate.js';
export * as schema from './schema/index.js';
export * from './schema/index.js';
export { MEMBER_MOVE_ENCRYPTED, MEMBER_MOVE_TABLES, type MemberMoveRule } from './member-move.js';
