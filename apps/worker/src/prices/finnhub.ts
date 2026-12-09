// SPDX-License-Identifier: AGPL-3.0-or-later
import { type PriceProvider, ProviderUnavailable, type Quote } from './provider.js';

// Finnhub (finnhub.io), one of ADR 0004's providers: a free key covers daily closes for US
// tickers, 60 calls a minute. `/quote` gives the previous close (`pc`) and the time of the last
// trade (`t`); an unknown ticker comes back all zeros. It doesn't say the currency: US tickers are
// quoted in US dollars, so its closes are recorded as USD, and a security in another currency with
// the same ticker isn't valued at them (#586).

export class FinnhubProvider implements PriceProvider {
  readonly name = 'finnhub';

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl = 'https://finnhub.io/api/v1',
  ) {}

  async quote(symbol: string): Promise<Quote | null> {
    const url = `${this.baseUrl}/quote?symbol=${encodeURIComponent(symbol)}`;
    let res: Response;
    try {
      // The key goes in a header, so it's never in a URL a log might keep.
      res = await this.fetchImpl(url, {
        headers: { 'X-Finnhub-Token': this.apiKey },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ProviderUnavailable(null);
    }
    if (res.status === 429 || res.status === 401 || res.status === 403 || res.status >= 500) {
      throw new ProviderUnavailable(res.status);
    }
    if (!res.ok) return null;
    const body = (await res.json()) as { c?: number; pc?: number; t?: number };
    const close = body.c && body.c > 0 ? body.c : body.pc && body.pc > 0 ? body.pc : null;
    if (close === null || !body.t) return null;
    return {
      symbol,
      asOf: new Date(body.t * 1000).toISOString().slice(0, 10),
      close,
      currency: 'USD',
    };
  }
}
