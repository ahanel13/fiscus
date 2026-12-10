// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto } from '@fiscus/crypto';
import type { Executor } from './client.js';
import { providerSetting, type StoredProvider } from './provider-settings.js';

// The price provider (#143, investments walkthrough I16, ADR 0004). None set: prices are entered
// by hand.

export const PRICE_SETTING_KEY = 'prices.provider';
export const PRICE_PROVIDERS = ['finnhub'] as const;
export type PriceProviderName = (typeof PRICE_PROVIDERS)[number];
const setting = providerSetting(PRICE_SETTING_KEY, PRICE_PROVIDERS);

export type StoredPricesValue = NonNullable<Awaited<ReturnType<typeof setting.readValue>>>;
export type StoredPrices = StoredProvider<PriceProviderName>;

export const readStoredPricesValue = (tx: Executor) => setting.readValue(tx);
export const readStoredPrices = (tx: Executor, crypto: FieldCrypto) => setting.read(tx, crypto);
export const encryptPriceKey = (crypto: FieldCrypto, apiKey: string) =>
  setting.encryptKey(crypto, apiKey);
