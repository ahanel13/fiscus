// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHarness, type WorkerHarness } from '../testing/harness.js';
import { HomeValues, RECHECK_AFTER_MS } from './home-values.js';
import { RentCastProvider, type ValuationProvider, ValuationUnavailable } from './rentcast.js';

// Homes and cars valued by hand (#152, I13, I15): the worker carries a trend forward to today, and
// asks the home value provider about homes that are due, sending only the address.
describe('home values (worker)', () => {
  let h: WorkerHarness;
  const silent = { log: () => {}, warn: () => {}, error: () => {} };
  const now = new Date('2026-12-08T12:00:00Z');
  const q = async (text: string, values: unknown[] = []) =>
    (await h.owner.query(text, values)).rows;

  async function valued(type: string, sql: string, values: unknown[] = []) {
    const id = await h.account({ householdId: h.householdId, owners: [h.memberId], type });
    await h.owner.query(`UPDATE accounts SET balance_mode = 'value' WHERE id = $1`, [id]);
    await h.owner.query(sql, [id, ...values]);
    return id;
  }
  async function withAddress(address: string) {
    const id = await valued(
      'property',
      `UPDATE accounts SET estimate_due_at = now() WHERE id = $1`,
    );
    const enc = await h.crypto.encrypt(
      { householdId: h.householdId, table: 'accounts', column: 'address_enc', rowId: id },
      address,
    );
    await h.owner.query(`UPDATE accounts SET address_enc = $2 WHERE id = $1`, [id, enc]);
    return id;
  }

  beforeAll(async () => {
    h = await startWorkerHarness();
  }, 120_000);

  afterAll(async () => {
    await h?.close();
  });

  it('carries a trend forward to today, once a day', async () => {
    // The trend runs to the real today (the household's time zone, UTC here).
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const car = await valued(
      'vehicle',
      `UPDATE accounts SET value_trend_bps = -1500 WHERE id = $1`,
    );
    await h.owner.query(
      `INSERT INTO balance_snapshots (account_id, household_id, as_of, balance_minor, source)
       VALUES ($1, $2, $3, 2000000, 'manual')`,
      [car, h.householdId, day(7)],
    );
    const homes = new HomeValues(h.worker.db, h.crypto, { provider: null }, silent);
    expect(await homes.trends()).toBe(1);
    const rows = await q(
      `SELECT as_of::text, balance_minor::int AS minor, source::text FROM balance_snapshots
       WHERE account_id = $1 ORDER BY as_of`,
      [car],
    );
    expect(rows).toHaveLength(8);
    expect(rows.at(-1)).toEqual({
      as_of: day(0),
      minor: Math.round(2_000_000 * 0.85 ** (7 / 365)),
      source: 'computed',
    });
    expect(await homes.trends()).toBe(0);
  });

  it('asks about a home that’s due, sending only its address, and keeps the estimate', async () => {
    const home = await withAddress('12 Elm Street, Springfield, IL, 62701');
    const asked: string[] = [];
    const provider: ValuationProvider = {
      name: 'rentcast',
      estimate: async (address) => {
        asked.push(address);
        return { valueMinor: 41_000_000, lowMinor: 39_000_000, highMinor: 43_000_000 };
      },
    };
    const homes = new HomeValues(h.worker.db, h.crypto, { now: () => now, provider }, silent);
    expect(await homes.estimates()).toBe(1);
    expect(asked).toEqual(['12 Elm Street, Springfield, IL, 62701']);
    const [row] = await q(
      `SELECT estimate_minor::int AS v, estimate_low_minor::int AS low, estimate_status AS s,
         estimate_provider AS p, estimate_due_at AS due FROM accounts WHERE id = $1`,
      [home],
    );
    expect(row).toMatchObject({ v: 41_000_000, low: 39_000_000, s: 'ok', p: 'rentcast' });
    expect(new Date(row.due).getTime()).toBe(now.getTime() + RECHECK_AFTER_MS);
    // Its balance isn't touched: the estimate is a suggestion.
    expect(await q(`SELECT 1 FROM balance_snapshots WHERE account_id = $1`, [home])).toEqual([]);
    // Not due again for a month.
    expect(await homes.estimates()).toBe(0);
  });

  it('says when there’s no estimate, and tries again tomorrow when the provider is down', async () => {
    const unknown = await withAddress('Nowhere');
    const down = await withAddress('34 Oak Street, Springfield, IL, 62701');
    let calls = 0;
    const provider: ValuationProvider = {
      name: 'rentcast',
      estimate: async (address) => {
        calls++;
        if (address === 'Nowhere') return null;
        throw new ValuationUnavailable(429);
      },
    };
    const homes = new HomeValues(h.worker.db, h.crypto, { now: () => now, provider }, silent);
    await homes.estimates();
    expect(calls).toBe(2);
    const rows = await q(
      `SELECT id, estimate_status AS s, estimate_due_at AS due FROM accounts WHERE id = ANY ($1)`,
      [[unknown, down]],
    );
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(unknown)).toMatchObject({ s: 'not_found' });
    expect(by.get(down)).toMatchObject({ s: null });
    expect(new Date(by.get(down).due).getTime()).toBe(now.getTime() + 86_400_000);
  });

  it('does nothing with no provider set up', async () => {
    const homes = new HomeValues(h.worker.db, h.crypto, { now: () => now }, silent);
    expect(await homes.estimates()).toBe(0);
  });
});

describe('RentCastProvider', () => {
  const respond =
    (status: number, body: unknown) => async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(_url), key: new Headers(init?.headers).get('X-Api-Key') });
      return new Response(JSON.stringify(body), { status });
    };
  let seen: { url: string; key: string | null }[] = [];

  it('asks for an address’s value, its key in a header, in cents', async () => {
    seen = [];
    const p = new RentCastProvider(
      'k-123',
      respond(200, {
        price: 412345.5,
        priceRangeLow: 390000,
        priceRangeHigh: 430000,
      }) as typeof fetch,
    );
    expect(await p.estimate('12 Elm St, Springfield, IL, 62701')).toEqual({
      valueMinor: 41_234_550,
      lowMinor: 39_000_000,
      highMinor: 43_000_000,
    });
    expect(seen[0]!.url).toContain('/avm/value?address=12%20Elm%20St%2C%20Springfield');
    expect(seen[0]!.url).not.toContain('k-123');
    expect(seen[0]!.key).toBe('k-123');
  });

  it('has nothing for an address it can’t value, and is unavailable on a bad key or limit', async () => {
    expect(
      await new RentCastProvider('k', respond(404, {}) as typeof fetch).estimate('x'),
    ).toBeNull();
    expect(
      await new RentCastProvider('k', respond(200, { price: 0 }) as typeof fetch).estimate('x'),
    ).toBeNull();
    for (const status of [401, 429, 503]) {
      await expect(
        new RentCastProvider('k', respond(status, {}) as typeof fetch).estimate('x'),
      ).rejects.toBeInstanceOf(ValuationUnavailable);
    }
  });
});
