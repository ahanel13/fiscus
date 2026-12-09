// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto } from '@fiscus/crypto';
import type { Executor } from './client.js';
import { providerSetting, type StoredProvider } from './provider-settings.js';

// The home value provider (#152, investments walkthrough I15, ADR 0004). None set: homes are
// valued by hand. With one, a home's address is sent to it, and nothing else.

export const VALUATION_SETTING_KEY = 'valuations.provider';
export const VALUATION_PROVIDERS = ['rentcast'] as const;
export type ValuationProviderName = (typeof VALUATION_PROVIDERS)[number];
const setting = providerSetting(VALUATION_SETTING_KEY, VALUATION_PROVIDERS);

export type StoredValuationsValue = NonNullable<Awaited<ReturnType<typeof setting.readValue>>>;
export type StoredValuations = StoredProvider<ValuationProviderName>;

export const readStoredValuationsValue = (tx: Executor) => setting.readValue(tx);
export const readStoredValuations = (tx: Executor, crypto: FieldCrypto) => setting.read(tx, crypto);
export const encryptValuationKey = (crypto: FieldCrypto, apiKey: string) =>
  setting.encryptKey(crypto, apiKey);
