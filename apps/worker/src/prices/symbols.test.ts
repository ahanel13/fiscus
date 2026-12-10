// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHarness, type WorkerHarness } from '../testing/harness.js';
import { parseNasdaqDirectory, SymbolDirectory } from './symbols.js';

const nasdaq = (rows: string[]) =>
  [
    'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares',
    ...rows,
    'File Creation Time: 1209202605:00|||||||',
  ].join('\n');
const other = (rows: string[]) =>
  [
    'ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol',
    ...rows,
    'File Creation Time: 1209202605:00|||||||',
  ].join('\r\n');
const filler = (prefix: string, n: number, line: (s: string) => string) =>
  Array.from({ length: n }, (_, i) => line(`${prefix}${String.fromCharCode(65 + (i % 26))}${i}`));

describe('Nasdaq symbol directory (#142)', () => {
  it('reads both files: names, ETFs, no test issues or odd symbols', () => {
    expect(
      parseNasdaqDirectory(
        nasdaq([
          'QQQ|Invesco QQQ Trust, Series 1|G|N|N|100|Y|N',
          'AAPL|Apple Inc. - Common Stock|Q|N|N|100|N|N',
          'ZXZZT|NASDAQ TEST STOCK|G|Y|N|100|N|N',
        ]),
      ),
    ).toEqual([
      { symbol: 'QQQ', name: 'Invesco QQQ Trust, Series 1', kind: 'etf' },
      { symbol: 'AAPL', name: 'Apple Inc. - Common Stock', kind: 'stock' },
    ]);
    expect(
      parseNasdaqDirectory(
        other([
          'VOO|Vanguard S&P 500 ETF|P|VOO|Y|100|N|VOO',
          'BRK.B|Berkshire Hathaway Inc. Class B|N|BRK B|N|100|N|BRK.B',
          'ABR$D|Arbor Realty Trust Preferred|N|ABRpD|N|100|N|ABR-D',
        ]),
      ),
    ).toEqual([
      { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', kind: 'etf' },
      { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc. Class B', kind: 'stock' },
    ]);
    expect(parseNasdaqDirectory('<html>moved</html>')).toEqual([]);
  });

  describe('weekly download', () => {
    let h: WorkerHarness;
    const silent = { log: () => {}, warn: () => {}, error: () => {} };
    const files = (first: string[], second: string[]) => {
      const asked: string[] = [];
      const fetchImpl = (async (url: string) => {
        asked.push(String(url));
        return new Response(
          String(url).endsWith('nasdaqlisted.txt') ? nasdaq(first) : other(second),
        );
      }) as unknown as typeof fetch;
      return { asked, fetchImpl };
    };

    beforeAll(async () => {
      h = await startWorkerHarness();
    }, 120_000);
    afterAll(async () => {
      await h?.close();
    });

    it('records the directory once a week, dropping what left it', async () => {
      const first = [
        'QQQ|Invesco QQQ Trust, Series 1|G|N|N|100|Y|N',
        ...filler('N', 120, (s) => `${s}|Nasdaq Co ${s}|Q|N|N|100|N|N`),
      ];
      const second = [
        'VOO|Vanguard S&P 500 ETF|P|VOO|Y|100|N|VOO',
        ...filler('Y', 120, (s) => `${s}|NYSE Co ${s}|N|${s}|N|100|N|${s}`),
      ];
      const one = files(first, second);
      const now = new Date('2026-12-09T12:00:00Z');
      const dir = new SymbolDirectory(
        h.worker.db,
        { fetchImpl: one.fetchImpl, now: () => now },
        silent,
      );
      expect(await dir.pass()).toBe(242);
      expect(one.asked).toHaveLength(2);
      const voo = await h.owner.query(`SELECT * FROM symbol_directory WHERE symbol = 'VOO'`);
      expect(voo.rows[0]).toMatchObject({
        name: 'Vanguard S&P 500 ETF',
        kind: 'etf',
        source: 'nasdaq',
      });
      // Not again within the week.
      expect(await dir.pass()).toBe(0);
      expect(one.asked).toHaveLength(2);
      // A week on: QQQ has left the directory.
      const later = new Date(Date.now() + 8 * 86_400_000);
      const two = files(first.slice(1), second);
      const again = new SymbolDirectory(
        h.worker.db,
        { fetchImpl: two.fetchImpl, now: () => later },
        silent,
      );
      expect(await again.pass()).toBe(241);
      expect(
        (await h.owner.query(`SELECT 1 FROM symbol_directory WHERE symbol = 'QQQ'`)).rows,
      ).toEqual([]);
    });

    it('keeps the last directory when a file comes back wrong', async () => {
      const later = new Date(Date.now() + 30 * 86_400_000);
      const bad = files(['QQQ|Invesco QQQ Trust|G|N|N|100|Y|N'], []);
      const dir = new SymbolDirectory(
        h.worker.db,
        { fetchImpl: bad.fetchImpl, now: () => later },
        silent,
      );
      expect(await dir.pass()).toBe(0);
      const n = await h.owner.query(`SELECT count(*)::int AS n FROM symbol_directory`);
      expect(n.rows[0].n).toBe(241);
    });

    it('loads only through the worker', async () => {
      await expect(h.owner.query(`SELECT fiscus_record_symbols('[]'::jsonb)`)).rejects.toThrow(
        /worker/,
      );
    });
  });
});
