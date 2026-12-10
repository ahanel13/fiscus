// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Database } from '@fiscus/db';
import { describeError } from '@fiscus/env';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

// The symbol directory (#142): every US exchange-listed stock and ETF with its name, from Nasdaq's
// public symbol directory (nasdaqlisted.txt: Nasdaq's; otherlisted.txt: NYSE's and the others'),
// so a ticker can be suggested while it's typed without asking anyone. Downloaded once a week; no
// key, and nothing about anyone is sent. Mutual funds aren't listed: Finnhub's search finds those.

export interface DirectorySymbol {
  symbol: string;
  name: string;
  kind: 'stock' | 'etf';
}

export const NASDAQ_DIRECTORY = 'https://www.nasdaqtrader.com/dynamic/SymDir';
const WEEK_MS = 7 * 24 * 60 * 60_000;

/**
 * One of Nasdaq's pipe-delimited directory files: a header row, the symbols, and a "File Creation
 * Time" footer. Test issues are left out, and so are symbols with characters a ticker field
 * wouldn't take (some preferred shares and units, like "ABR$D").
 */
export function parseNasdaqDirectory(text: string): DirectorySymbol[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[0]?.split('|') ?? [];
  const col = (name: string) => header.indexOf(name);
  const symbolAt = col('Symbol') >= 0 ? col('Symbol') : col('ACT Symbol');
  const nameAt = col('Security Name');
  const etfAt = col('ETF');
  const testAt = col('Test Issue');
  if (symbolAt < 0 || nameAt < 0) return [];
  const out: DirectorySymbol[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith('File Creation Time')) continue;
    const f = line.split('|');
    const symbol = (f[symbolAt] ?? '').trim().toUpperCase();
    const name = (f[nameAt] ?? '').trim();
    if (!/^[A-Z0-9.]{1,20}$/.test(symbol) || !name) continue;
    if (testAt >= 0 && f[testAt] === 'Y') continue;
    out.push({ symbol, name: name.slice(0, 300), kind: f[etfAt] === 'Y' ? 'etf' : 'stock' });
  }
  return out;
}

export interface SymbolDirectoryOptions {
  /** How often it looks; it downloads at most once a week. */
  checkEveryMs: number;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

export class SymbolDirectory {
  readonly #db: Database;
  readonly #options: SymbolDirectoryOptions;
  readonly #logger: Pick<Logger, 'log' | 'warn' | 'error'>;
  #lastCheck = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(
    db: Database,
    options: Partial<SymbolDirectoryOptions> = {},
    logger?: Pick<Logger, 'log' | 'warn' | 'error'>,
  ) {
    this.#db = db;
    this.#options = { checkEveryMs: 6 * 60 * 60_000, ...options };
    this.#logger = logger ?? new Logger('SymbolDirectory');
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      if (!this.#running) this.#running = this.maybePass().finally(() => (this.#running = null));
    }, 60_000);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  async maybePass(): Promise<void> {
    const now = (this.#options.now?.() ?? new Date()).getTime();
    if (now - this.#lastCheck < this.#options.checkEveryMs) return;
    this.#lastCheck = now;
    try {
      await this.pass();
    } catch (error) {
      this.#logger.error(`Symbol directory refresh failed: ${describeError(error)}`);
    }
  }

  /** Downloads the directory when it's a week old (or missing). Returns the symbols recorded. */
  async pass(): Promise<number> {
    const now = this.#options.now?.() ?? new Date();
    const { rows } = await this.#db.execute<{ at: string | Date | null }>(
      sql`SELECT max(updated_at) AS at FROM symbol_directory WHERE source = 'nasdaq'`,
    );
    const at = rows[0]?.at;
    if (at && now.getTime() - new Date(at).getTime() < WEEK_MS) return 0;
    const symbols: DirectorySymbol[] = [];
    for (const file of ['nasdaqlisted.txt', 'otherlisted.txt']) {
      const text = await this.#download(file);
      const parsed = parseNasdaqDirectory(text);
      // A file that came back empty or changed shape keeps last week's directory.
      if (parsed.length < 100) {
        this.#logger.warn(`Nasdaq's ${file} had ${parsed.length} symbols; keeping the last ones`);
        return 0;
      }
      symbols.push(...parsed);
    }
    const { rows: recorded } = await this.#db.execute<{ n: number }>(
      sql`SELECT fiscus_record_symbols(${JSON.stringify(symbols)}::jsonb) AS n`,
    );
    this.#logger.log(`Recorded ${recorded[0]?.n ?? 0} symbols from Nasdaq's directory`);
    return recorded[0]?.n ?? 0;
  }

  async #download(file: string): Promise<string> {
    const res = await (this.#options.fetchImpl ?? fetch)(
      `${this.#options.baseUrl ?? NASDAQ_DIRECTORY}/${file}`,
      { signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'Fiscus' } },
    );
    if (!res.ok) throw new Error(`Nasdaq's ${file}: HTTP ${res.status}`);
    return res.text();
  }
}
