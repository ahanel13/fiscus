// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldContext, FieldCrypto } from '@fiscus/crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Executor } from './client.js';
import { instanceSettings } from './schema/instance-settings.js';

// The price provider an instance admin set on the Server page (#143, investments walkthrough I16,
// ADR 0004), kept in instance settings under its own key, outside the registry of plain settings:
// its API key is encrypted with the instance key (bound to this setting), and never returned,
// logged or in activity. None set: prices are entered by hand.

export const PRICE_SETTING_KEY = 'prices.provider';
export const PRICE_PROVIDERS = ['finnhub'] as const;
export type PriceProviderName = (typeof PRICE_PROVIDERS)[number];

const keyContext: FieldContext = {
  table: 'instance_settings',
  column: 'value',
  rowId: PRICE_SETTING_KEY,
};

const storedSchema = z.object({
  provider: z.enum(PRICE_PROVIDERS),
  /** Base64 of the ciphertext. */
  apiKeyEnc: z.string(),
});
export type StoredPricesValue = z.infer<typeof storedSchema>;

export interface StoredPrices {
  provider: PriceProviderName;
  apiKey: string | null;
  /** The key is saved but couldn't be decrypted (a master key no longer here): set it again. */
  keyUnreadable: boolean;
}

export async function readStoredPricesValue(tx: Executor): Promise<StoredPricesValue | null> {
  const [row] = await tx
    .select({ value: instanceSettings.value })
    .from(instanceSettings)
    .where(eq(instanceSettings.key, PRICE_SETTING_KEY));
  const parsed = storedSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

/** The provider, its key decrypted, or null when none is set. */
export async function readStoredPrices(
  tx: Executor,
  crypto: FieldCrypto,
): Promise<StoredPrices | null> {
  const v = await readStoredPricesValue(tx);
  if (!v) return null;
  try {
    const apiKey = crypto.decryptInstance(keyContext, Buffer.from(v.apiKeyEnc, 'base64'));
    return { provider: v.provider, apiKey, keyUnreadable: false };
  } catch {
    return { provider: v.provider, apiKey: null, keyUnreadable: true };
  }
}

/** The key, encrypted for storing in the setting (base64). */
export function encryptPriceKey(crypto: FieldCrypto, apiKey: string): string {
  return crypto.encryptInstance(keyContext, apiKey).toString('base64');
}
