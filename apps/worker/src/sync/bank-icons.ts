// SPDX-License-Identifier: AGPL-3.0-or-later
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { accounts, type Database, institutions, systemContext, withContext } from '@fiscus/db';
import { and, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { INSTITUTION_REFRESH_MS } from './institution.js';

// Banks' logos from their own sites (#613), for a provider that sends none (SimpleFIN). The
// worker asks the bank's own domain for its icon, once a month, and keeps it, so the browser
// loads it from Fiscus's own origin. Never through a third-party icon service: that would learn
// which banks the households use; the bank learns only that this server fetched its icon.
//
// Only what a plain public site would serve: https, a name that resolves to public addresses
// only (never this server's network), redirects followed only within the bank's own domain, a
// PNG of at most 64 KB (what institutions keep). Anything else is no logo: initials, as now.

/** What institutions keep (institutions_logo_size). */
export const ICON_MAX_BYTES = 65_536;
/** Of a home page, enough to find its <link rel=icon>s in the head. */
const PAGE_MAX_BYTES = 512 * 1024;
/** How many banks one sync looks for, so a first sync doesn't stall. */
export const ICONS_PER_SYNC = 5;
const USER_AGENT = 'Fiscus (bank icon)';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Lookup = (host: string) => Promise<string[]>;

export interface IconFetchOptions {
  fetchImpl?: Fetch;
  /** Resolves a name to its addresses: DNS by default. */
  resolve?: Lookup;
}

const resolveAll: Lookup = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** An address on a private, local or reserved network: never fetched. */
export function privateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = address.toLowerCase();
  if (v6.startsWith('::ffff:')) return privateAddress(v6.slice(7));
  return (
    v6 === '::' ||
    v6 === '::1' ||
    v6.startsWith('fc') ||
    v6.startsWith('fd') ||
    v6.startsWith('fe8') ||
    v6.startsWith('fe9') ||
    v6.startsWith('fea') ||
    v6.startsWith('feb')
  );
}

/** The bank's domain: its host without "www.". */
const domainOf = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** On the bank's own domain: the same name, or one under it ("www.", "static."). */
export function sameSite(host: string, bankHost: string): boolean {
  const h = host.toLowerCase();
  const d = domainOf(bankHost);
  return h === d || h.endsWith(`.${d}`);
}

/** An https URL on the bank's own domain, at a public address; else null. */
async function allowed(raw: string, bankHost: string, resolve: Lookup): Promise<URL | null> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return null;
  if (isIP(u.hostname) || !sameSite(u.hostname, bankHost)) return null;
  const addresses = await resolve(u.hostname).catch(() => []);
  if (addresses.length === 0 || addresses.some(privateAddress)) return null;
  return u;
}

/**
 * GETs `url` on the bank's domain, following up to 3 redirects that stay on it. Reads at most
 * `max` bytes; more is refused.
 */
async function get(
  url: URL,
  bankHost: string,
  max: number,
  accept: string,
  { fetchImpl = fetch, resolve = resolveAll }: IconFetchOptions,
): Promise<{ url: URL; bytes: Uint8Array } | null> {
  let at: URL | null = url;
  for (let hop = 0; at && hop <= 3; hop++) {
    const res = await fetchImpl(at.href, {
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(5_000),
      headers: { accept, 'user-agent': USER_AGENT },
    });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      at = next ? await allowed(new URL(next, at).href, bankHost, resolve) : null;
      continue;
    }
    if (!res.ok) return null;
    if (Number(res.headers.get('content-length') ?? 0) > max) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > max) return null;
    return { url: at, bytes };
  }
  return null;
}

/** The icons a page's head names, the largest kinds first: apple-touch-icon, then PNG icons. */
export function iconLinks(html: string): string[] {
  const touch: string[] = [];
  const png: string[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) =>
      new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
        .exec(tag)
        ?.slice(1)
        .find(Boolean);
    const rel = (attr('rel') ?? '').toLowerCase().split(/\s+/);
    const href = attr('href');
    if (!href) continue;
    if (rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')) {
      touch.push(href);
    } else if (
      rel.includes('icon') &&
      ((attr('type') ?? '').toLowerCase() === 'image/png' || /\.png(\?|$)/i.test(href))
    ) {
      png.push(href);
    }
  }
  return [...touch, ...png];
}

/** The bank's icon from its own site, as a PNG of at most 64 KB; else null. */
export async function fetchBankIcon(
  site: string,
  options: IconFetchOptions = {},
): Promise<Buffer | null> {
  const resolve = options.resolve ?? resolveAll;
  const home = await allowed(site, new URL(site).hostname, resolve);
  if (!home) return null;
  const bankHost = home.hostname;
  const page = await get(home, bankHost, PAGE_MAX_BYTES, 'text/html', options).catch(() => null);
  const candidates = [
    ...(page ? iconLinks(new TextDecoder().decode(page.bytes)) : []).map(
      (href) => new URL(href, page!.url).href,
    ),
    new URL('/apple-touch-icon.png', home).href,
  ];
  for (const href of [...new Set(candidates)].slice(0, 6)) {
    const u = await allowed(href, bankHost, resolve);
    if (!u) continue;
    const got = await get(u, bankHost, ICON_MAX_BYTES, 'image/png', options).catch(() => null);
    if (got && PNG.every((b, i) => got.bytes[i] === b)) return Buffer.from(got.bytes);
  }
  return null;
}

/**
 * After a connection syncs, looks for the icons of the banks its accounts are at that have a site
 * and no logo from their provider (#613): at most once a month each, a few at a time.
 */
export async function refreshBankIcons(
  job: { db: Database; householdId: string; connectionId: string },
  {
    limit = ICONS_PER_SYNC,
    now = new Date(),
    ...options
  }: IconFetchOptions & {
    limit?: number;
    now?: Date;
  } = {},
): Promise<{ found: number; looked: number }> {
  // The banks this connection's accounts are at: the household's to read.
  const ids = (
    await withContext(job.db, systemContext(job.householdId), (tx) =>
      tx
        .selectDistinct({ id: accounts.institutionId })
        .from(accounts)
        .where(and(eq(accounts.connectionId, job.connectionId), isNotNull(accounts.institutionId))),
    )
  ).map((r) => r.id!);
  if (ids.length === 0) return { found: 0, looked: 0 };
  // Institutions are global reference data, outside any household.
  const due = await job.db
    .select({ id: institutions.id, url: institutions.url })
    .from(institutions)
    .where(
      and(
        inArray(institutions.id, ids),
        isNotNull(institutions.url),
        isNull(institutions.logoPng),
        or(
          isNull(institutions.displayCheckedAt),
          lt(institutions.displayCheckedAt, new Date(now.getTime() - INSTITUTION_REFRESH_MS)),
        ),
      ),
    )
    .limit(limit);
  let found = 0;
  for (const bank of due) {
    const icon = await fetchBankIcon(bank.url!, options).catch(() => null);
    if (icon) found++;
    await job.db
      .update(institutions)
      .set({ ...(icon ? { logoPng: icon } : {}), displayCheckedAt: now, updatedAt: now })
      .where(eq(institutions.id, bank.id));
  }
  return { found, looked: due.length };
}
