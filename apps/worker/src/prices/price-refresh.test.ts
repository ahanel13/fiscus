// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHarness, type WorkerHarness } from '../testing/harness.js';
import { FinnhubProvider } from './finnhub.js';
import { PriceRefresh } from './price-refresh.js';
import { type PriceProvider, ProviderUnavailable } from './provider.js';

// Daily prices (#143, I16): the worker fetches closes for every ticker held, once a day, and
// records them; the provider sees tickers, never households; when it's down, the last prices stay.
describe('price refresh (worker)', () => {
  let h: WorkerHarness;
  const silent = { log: () => {}, warn: () => {}, error: () => {} };
  const q = async (text: string, values: unknown[] = []) =>
    (await h.owner.query(text, values)).rows;

  beforeAll(async () => {
    h = await startWorkerHarness();
    const account = await h.account({
      householdId: h.householdId,
      owners: [h.memberId],
      type: 'investment',
    });
    for (const [ticker, quantity] of [
      ['vti', 10],
      ['AAPL', 3],
      ['GONE', 0],
    ] as const) {
      const id = randomUUID();
      await h.owner.query(
        `INSERT INTO securities (id, household_id, ticker, name, type, currency)
           VALUES ($1, $2, $3, $3, 'stock', 'USD');
         INSERT INTO holdings (id, household_id, account_id, security_id, quantity, source)
           VALUES (gen_random_uuid(), $2, $4, $1, $5, 'manual')`
          .replace('$1', `'${id}'`)
          .replaceAll('$2', `'${h.householdId}'`)
          .replace('$3', `'${ticker}'`)
          .replace('$3', `'${ticker}'`)
          .replace('$4', `'${account}'`)
          .replace('$1', `'${id}'`)
          .replace('$5', String(quantity)),
      );
    }
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  it('asks for each ticker held, once a day, and records the closes', async () => {
    const asked: string[] = [];
    const provider: PriceProvider = {
      name: 'fake',
      quote: async (symbol) => {
        asked.push(symbol);
        return symbol === 'AAPL'
          ? null
          : { symbol, asOf: '2026-12-07', close: 301.25, currency: 'USD' };
      },
    };
    const refresh = new PriceRefresh(h.worker.db, h.crypto, { provider, spacingMs: 0 }, silent);
    expect(await refresh.pass()).toBe(1);
    // Held tickers only, upper-cased; nothing about who holds them.
    expect(asked).toEqual(['AAPL', 'VTI']);
    expect(await q(`SELECT symbol, as_of::text, close::text FROM prices`)).toEqual([
      { symbol: 'VTI', as_of: '2026-12-07', close: '301.2500000000' },
    ]);
    expect(await refresh.pass()).toBe(0);
    expect(asked).toHaveLength(2);
  });

  it('keeps the last prices when the provider is down', async () => {
    const provider: PriceProvider = {
      name: 'down',
      quote: async () => {
        throw new ProviderUnavailable(503);
      },
    };
    const refresh = new PriceRefresh(h.worker.db, h.crypto, { provider, spacingMs: 0 }, silent);
    expect(await refresh.pass()).toBe(0);
    expect(await q(`SELECT count(*)::int AS n FROM prices`)).toEqual([{ n: 1 }]);
  });

  it('does nothing with no provider set up', async () => {
    const refresh = new PriceRefresh(h.worker.db, h.crypto, { spacingMs: 0 }, silent);
    expect(await refresh.pass()).toBe(0);
  });
});

describe('FinnhubProvider', () => {
  const respond = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('reads a close and its day, with the key in a header', async () => {
    let seen: { url: string; key: string | null } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, key: new Headers(init.headers).get('X-Finnhub-Token') };
      return new Response(JSON.stringify({ c: 0, pc: 101.5, t: 1796688000 }));
    }) as unknown as typeof fetch;
    const q = await new FinnhubProvider('secret-key', fetchImpl).quote('VTI');
    expect(q).toEqual({ symbol: 'VTI', asOf: '2026-12-08', close: 101.5, currency: null });
    expect(seen).toEqual({ url: 'https://finnhub.io/api/v1/quote?symbol=VTI', key: 'secret-key' });
  });

  it('knows nothing of an unknown ticker, and says when it’s unavailable', async () => {
    expect(
      await new FinnhubProvider('k', respond(200, { c: 0, pc: 0, t: 0 })).quote('NOPE'),
    ).toBeNull();
    await expect(new FinnhubProvider('k', respond(429, {})).quote('VTI')).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
  });
});
