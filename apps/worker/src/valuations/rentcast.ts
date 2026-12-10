// SPDX-License-Identifier: AGPL-3.0-or-later

// Home value providers (#152, ADR 0004, investments walkthrough I15): what the worker asks for a
// home's estimated value. Pluggable; off until an admin sets one up on the Server page. A provider
// is sent an address and nothing else.

export interface Estimate {
  /** Minor units (cents). */
  valueMinor: number;
  lowMinor: number | null;
  highMinor: number | null;
}

export interface ValuationProvider {
  readonly name: string;
  /** The estimate for an address, or null when the provider has none for it. */
  estimate(address: string): Promise<Estimate | null>;
}

/** The provider couldn't be reached, refused the key, or is over its limit: try again later. */
export class ValuationUnavailable extends Error {
  constructor(readonly status: number | null) {
    super(`Home value provider unavailable${status ? ` (${status})` : ''}`);
  }
}

const cents = (dollars: unknown) =>
  typeof dollars === 'number' && Number.isFinite(dollars) && dollars > 0
    ? Math.round(dollars * 100)
    : null;

/**
 * RentCast (rentcast.io): `GET /v1/avm/value?address=` gives `price`, `priceRangeLow` and
 * `priceRangeHigh` in US dollars, with the comparable sales it used (not kept). Its free plan
 * covers 50 requests a month: about one a month per home.
 */
export class RentCastProvider implements ValuationProvider {
  readonly name = 'rentcast';

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl = 'https://api.rentcast.io/v1',
  ) {}

  async estimate(address: string): Promise<Estimate | null> {
    const url = `${this.baseUrl}/avm/value?address=${encodeURIComponent(address)}&compCount=5`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { 'X-Api-Key': this.apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ValuationUnavailable(null);
    }
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      throw new ValuationUnavailable(res.status);
    }
    // An address it can't match, or too few comparable sales near it.
    if (!res.ok) return null;
    const body = (await res.json()) as {
      price?: unknown;
      priceRangeLow?: unknown;
      priceRangeHigh?: unknown;
    };
    const valueMinor = cents(body.price);
    if (valueMinor === null) return null;
    return {
      valueMinor,
      lowMinor: cents(body.priceRangeLow),
      highMinor: cents(body.priceRangeHigh),
    };
  }
}
