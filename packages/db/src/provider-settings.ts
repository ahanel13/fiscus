// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldContext, FieldCrypto } from '@fiscus/crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Executor } from './client.js';
import { instanceSettings } from './schema/instance-settings.js';

// An outside provider an instance admin set on the Server page (ADR 0004): prices (#143), home
// values (#152). Each is kept in instance settings under its own key, outside the registry of
// plain settings: its API key is encrypted with the instance key (bound to that setting), and
// never returned, logged or in activity. None set: the provider is off.

export interface StoredProvider<P extends string> {
  provider: P;
  apiKey: string | null;
  /** The key is saved but couldn't be decrypted (a master key no longer here): set it again. */
  keyUnreadable: boolean;
}

export function providerSetting<const P extends readonly [string, ...string[]]>(
  key: string,
  providers: P,
) {
  const keyContext: FieldContext = { table: 'instance_settings', column: 'value', rowId: key };
  const storedSchema = z.object({
    provider: z.enum(providers),
    /** Base64 of the ciphertext. */
    apiKeyEnc: z.string(),
  });
  type Value = z.infer<typeof storedSchema>;

  async function readValue(tx: Executor): Promise<Value | null> {
    const [row] = await tx
      .select({ value: instanceSettings.value })
      .from(instanceSettings)
      .where(eq(instanceSettings.key, key));
    const parsed = storedSchema.safeParse(row?.value);
    return parsed.success ? parsed.data : null;
  }

  return {
    key,
    providers,
    readValue,
    /** The provider, its key decrypted, or null when none is set. */
    async read(tx: Executor, crypto: FieldCrypto): Promise<StoredProvider<P[number]> | null> {
      const v = await readValue(tx);
      if (!v) return null;
      try {
        const apiKey = crypto.decryptInstance(keyContext, Buffer.from(v.apiKeyEnc, 'base64'));
        return { provider: v.provider, apiKey, keyUnreadable: false };
      } catch {
        return { provider: v.provider, apiKey: null, keyUnreadable: true };
      }
    },
    /** The key, encrypted for storing in the setting (base64). */
    encryptKey(crypto: FieldCrypto, apiKey: string): string {
      return crypto.encryptInstance(keyContext, apiKey).toString('base64');
    },
  };
}
