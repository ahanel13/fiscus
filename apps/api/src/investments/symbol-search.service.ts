// SPDX-License-Identifier: AGPL-3.0-or-later
import { FieldCrypto } from '@fiscus/crypto';
import { type Executor, readStoredPrices } from '@fiscus/db';
import type { SecuritySuggestion, SecurityType } from '@fiscus/shared';
import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { HouseholdContext } from '../households/household-context.js';
import { HouseholdScope } from '../households/household-scope.js';

// Ticker suggestions while one is typed (#142): your household's securities, then the symbol
// directory (Nasdaq's US-listed stocks and ETFs, loaded weekly by the worker), then, when those are
// thin, Finnhub's symbol search with the server's price key. Finnhub sees only what was typed,
// never who typed it; its answers are cached for a day and kept in the directory, so the same
// search is local next time. Without a key, or when it's down, the local ones are all there is.

const LIMIT = 10;
/** Fewer local matches than this, and Finnhub is asked too. */
const THIN = 4;
const DAY_MS = 86_400_000;
const CACHE_MAX = 500;

type Kind = 'stock' | 'etf' | 'fund' | 'other';
const typeOf = (kind: string): SecurityType =>
  kind === 'etf' ? 'etf' : kind === 'fund' ? 'mutual_fund' : kind === 'stock' ? 'stock' : 'other';

/** Finnhub's description of a symbol's type, as the directory keeps it. */
export function finnhubKind(type: string): Kind {
  if (/fund/i.test(type)) return 'fund';
  if (/etp|etf/i.test(type)) return 'etf';
  if (/stock|adr|reit|equity/i.test(type)) return 'stock';
  return 'other';
}

/** `q` as a LIKE pattern's literal text. */
const literal = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

type Found = {
  symbol: string;
  name: string;
  kind: Kind;
};

@Injectable()
export class SymbolSearchService {
  readonly #logger = new Logger('SymbolSearch');
  readonly #cache = new Map<string, { at: number; found: Found[] }>();
  /** For tests: Finnhub's fetch. */
  fetchImpl: typeof fetch = fetch;
  finnhubUrl = 'https://finnhub.io/api/v1';

  constructor(
    private readonly scope: HouseholdScope,
    private readonly crypto: FieldCrypto,
  ) {}

  async search(ctx: HouseholdContext, q: string): Promise<SecuritySuggestion[]> {
    const text = q.trim();
    const upper = text.toUpperCase();
    const like = `${literal(upper)}%`;
    const contains = `%${literal(text)}%`;
    const out: SecuritySuggestion[] = [];
    const seen = new Set<string>();
    const add = (s: SecuritySuggestion) => {
      if (out.length >= LIMIT || seen.has(s.ticker)) return;
      seen.add(s.ticker);
      out.push(s);
    };
    const apiKey = await this.scope.run(ctx, async (tx) => {
      const { rows: own } = await tx.execute<{
        id: string;
        ticker: string;
        name: string;
        type: SecurityType;
      }>(sql`
        SELECT id, upper(ticker) AS ticker, name, type::text AS type FROM securities
        WHERE ticker IS NOT NULL AND type <> 'cash'
          AND (upper(ticker) LIKE ${like} OR name ILIKE ${contains})
        ORDER BY upper(ticker) = ${upper} DESC, length(ticker), ticker
        LIMIT 5`);
      for (const s of own) {
        add({
          ticker: s.ticker,
          name: s.name,
          type: s.type,
          securityId: s.id,
          source: 'household',
        });
      }
      for (const d of await this.#directory(tx, upper, like, contains)) {
        add({
          ticker: d.symbol,
          name: d.name,
          type: typeOf(d.kind),
          securityId: null,
          source: 'directory',
        });
      }
      if (out.length >= THIN || text.length < 2) return null;
      const stored = await readStoredPrices(tx, this.crypto);
      return stored?.provider === 'finnhub' ? stored.apiKey : null;
    });
    if (!apiKey) return out;
    // Asked outside the transaction: no connection is held while Finnhub answers.
    const { found, fresh } = await this.#finnhub(apiKey, text);
    for (const d of found) {
      add({
        ticker: d.symbol,
        name: d.name,
        type: typeOf(d.kind),
        securityId: null,
        source: 'finnhub',
      });
    }
    if (fresh && found.length) {
      try {
        await this.scope.run(ctx, (tx) =>
          tx.execute(sql`SELECT fiscus_remember_symbols(${JSON.stringify(found)}::jsonb)`),
        );
      } catch (error) {
        this.#logger.warn(`Keeping Finnhub's symbols failed: ${String(error)}`);
      }
    }
    return out;
  }

  async #directory(tx: Executor, upper: string, like: string, contains: string): Promise<Found[]> {
    const { rows } = await tx.execute<Found>(sql`
      (SELECT symbol, name, kind FROM symbol_directory WHERE symbol LIKE ${like}
        ORDER BY symbol = ${upper} DESC, length(symbol), symbol LIMIT ${LIMIT})
      UNION ALL
      (SELECT symbol, name, kind FROM symbol_directory
        WHERE symbol NOT LIKE ${like} AND name ILIKE ${contains}
        ORDER BY length(name), name LIMIT ${LIMIT})`);
    return rows;
  }

  /** Finnhub's matches for `q`, cached for a day; none when it's down. */
  async #finnhub(apiKey: string, q: string): Promise<{ found: Found[]; fresh: boolean }> {
    const key = q.toLowerCase();
    const hit = this.#cache.get(key);
    if (hit && Date.now() - hit.at < DAY_MS) return { found: hit.found, fresh: false };
    let found: Found[];
    try {
      const res = await this.fetchImpl(
        `${this.finnhubUrl}/search?q=${encodeURIComponent(q)}&exchange=US`,
        { headers: { 'X-Finnhub-Token': apiKey }, signal: AbortSignal.timeout(4_000) },
      );
      if (!res.ok) return { found: [], fresh: false };
      const body = (await res.json()) as {
        result?: { symbol?: string; description?: string; type?: string }[];
      };
      found = (body.result ?? [])
        .map((r) => ({
          symbol: (r.symbol ?? '').toUpperCase(),
          name: (r.description ?? '').trim().slice(0, 300),
          kind: finnhubKind(r.type ?? ''),
        }))
        // US symbols only: a class like BRK.B, never another market's suffix (FSKAX.MX).
        .filter((r) => /^[A-Z0-9]{1,10}(\.[A-Z])?$/.test(r.symbol) && r.name)
        .slice(0, LIMIT);
    } catch {
      return { found: [], fresh: false };
    }
    if (this.#cache.size >= CACHE_MAX) this.#cache.delete(this.#cache.keys().next().value!);
    this.#cache.set(key, { at: Date.now(), found });
    return { found, fresh: true };
  }
}
