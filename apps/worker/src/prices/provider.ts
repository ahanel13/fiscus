// SPDX-License-Identifier: AGPL-3.0-or-later

// Price providers (#143, ADR 0004, investments walkthrough I16): what the daily refresh asks for a
// ticker. Pluggable; off until an admin sets one up on the Server page, so prices are entered by
// hand by default. A provider sees tickers, never households.

export interface Quote {
  symbol: string;
  /** The day the close is for, YYYY-MM-DD. */
  asOf: string;
  close: number;
  currency: string | null;
}

export interface PriceProvider {
  readonly name: string;
  /** The last close for a ticker, or null when the provider doesn't know it. */
  quote(symbol: string): Promise<Quote | null>;
}

/** The provider couldn't be reached or refused: the refresh stops and keeps the last prices. */
export class ProviderUnavailable extends Error {
  constructor(readonly status: number | null) {
    super(`Price provider unavailable${status ? ` (${status})` : ''}`);
  }
}
