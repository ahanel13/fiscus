// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHarness, type WorkerHarness } from '../testing/harness.js';
import { FinnhubProvider } from './finnhub.js';
import { PriceRefresh } from './price-refresh.js';
import { type PriceProvider, ProviderUnavailable } from './provider.js';

// Daily prices (#143, I16): the worker fetches closes for every ticker held, once a day, and
// records them; the provider sees tickers, never households; when it's down, the last prices stay.
describe('price refresh (worker)', () => {
  let h: WorkerHarness;
  let account = '';
  const silent = { log: () => {}, warn: () => {}, error: () => {} };
  const q = async (text: string, values: unknown[] = []) =>
    (await h.owner.query(text, values)).rows;

  beforeAll(async () => {
    h = await startWorkerHarness();
    account = await h.account({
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
    expect(await refresh.pass()).toBe(4);
    // Held tickers, upper-cased, and the benchmarks' (#147); nothing about who holds them.
    expect(asked).toEqual(['AAPL', 'BND', 'SPY', 'VT', 'VTI']);
    expect(
      await q(`SELECT symbol, as_of::text, close::text FROM prices WHERE symbol = 'VTI'`),
    ).toEqual([{ symbol: 'VTI', as_of: '2026-12-07', close: '301.2500000000' }]);
    expect(await refresh.pass()).toBe(0);
    expect(asked).toHaveLength(5);

    // Held from later in the day: priced at the next look, not tomorrow. AAPL, which the
    // provider didn't know, isn't asked again today.
    const id = randomUUID();
    await h.owner.query(
      `INSERT INTO securities (id, household_id, ticker, name, type, currency)
         VALUES ($1, $2, 'NEWT', 'New Today', 'etf', 'USD')`,
      [id, h.householdId],
    );
    await h.owner.query(
      `INSERT INTO holdings (id, household_id, account_id, security_id, quantity, source)
         VALUES (gen_random_uuid(), $1, $2, $3, 5, 'manual')`,
      [h.householdId, account, id],
    );
    expect(await refresh.pass()).toBe(1);
    expect(asked.slice(5)).toEqual(['NEWT']);
    await h.owner.query(`DELETE FROM prices WHERE symbol = 'NEWT'`);
    await h.owner.query(`DELETE FROM securities WHERE id = $1`, [id]);
  });

  it('never asks for a coin: "BTC" is a listed fund’s ticker too (#146)', async () => {
    const id = randomUUID();
    await h.owner.query(
      `INSERT INTO securities (id, household_id, ticker, name, type, currency)
         VALUES ($1, $2, 'BTC', 'Bitcoin', 'crypto', 'USD')`,
      [id, h.householdId],
    );
    await h.owner.query(
      `INSERT INTO holdings (id, household_id, account_id, security_id, quantity, source)
         VALUES (gen_random_uuid(), $1, $2, $3, 0.5, 'manual')`,
      [h.householdId, account, id],
    );
    const { rows } = await h.worker.db.execute<{ symbol: string }>(
      sql`SELECT symbol FROM fiscus_held_tickers()`,
    );
    expect(rows.map((r) => r.symbol)).not.toContain('BTC');
    await h.owner.query(`DELETE FROM securities WHERE id = $1`, [id]);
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
    expect(await q(`SELECT count(*)::int AS n FROM prices`)).toEqual([{ n: 4 }]);
  });

  it('does nothing with no provider set up', async () => {
    const refresh = new PriceRefresh(h.worker.db, h.crypto, { spacingMs: 0 }, silent);
    expect(await refresh.pass()).toBe(0);
  });

  it('revalues an account entered by hand from its trades at the newest prices (#142)', async () => {
    const [vti] = await q(`SELECT id FROM securities WHERE ticker = 'vti'`);
    await h.owner.query(
      `INSERT INTO investment_transactions (id, household_id, account_id, security_id, date, type,
         quantity, price, amount_minor, source)
       VALUES (gen_random_uuid(), $1, $2, $3, '2026-12-01', 'buy', 10, 280, -280000, 'manual')`,
      [h.householdId, account, vti!.id],
    );
    const now = () => new Date('2026-12-08T12:00:00Z');
    const refresh = new PriceRefresh(h.worker.db, h.crypto, { spacingMs: 0, now }, silent);
    expect(await refresh.revalue()).toBe(3);
    const rows = await q(
      `SELECT as_of::text, balance_minor::int AS minor, source::text FROM balance_snapshots
       WHERE account_id = $1 ORDER BY as_of`,
      [account],
    );
    // The trade's price, then the close recorded above (301.25) from its day on.
    expect(rows).toEqual([
      { as_of: '2026-12-01', minor: 280_000, source: 'holdings' },
      { as_of: '2026-12-07', minor: 301_250, source: 'holdings' },
      { as_of: '2026-12-08', minor: 301_250, source: 'holdings' },
    ]);
    // Nothing changed: nothing written.
    expect(await refresh.revalue()).toBe(0);
  });

  it('revalues a closed one through the day it closed, its household included (#585)', async () => {
    const [{ timezone }] = (await q(`SELECT timezone FROM households WHERE id = $1`, [
      h.householdId,
    ])) as [{ timezone: string }];
    await h.owner.query(
      `UPDATE accounts SET closed_at = ('2026-12-07'::date)::timestamp AT TIME ZONE $2 WHERE id = $1`,
      [account, timezone],
    );
    try {
      const now = () => new Date('2026-12-09T12:00:00Z');
      const refresh = new PriceRefresh(h.worker.db, h.crypto, { spacingMs: 0, now }, silent);
      // The 8th's is gone: it closed on the 7th.
      expect(await refresh.revalue()).toBe(1);
      expect(
        await q(`SELECT as_of::text FROM balance_snapshots WHERE account_id = $1 ORDER BY as_of`, [
          account,
        ]),
      ).toEqual([{ as_of: '2026-12-01' }, { as_of: '2026-12-07' }]);
    } finally {
      await h.owner.query(`UPDATE accounts SET closed_at = NULL WHERE id = $1`, [account]);
    }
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
    expect(q).toEqual({ symbol: 'VTI', asOf: '2026-12-08', close: 101.5, currency: 'USD' });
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
