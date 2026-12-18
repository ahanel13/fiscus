// SPDX-License-Identifier: AGPL-3.0-or-later
import { systemContext, withContext } from '@fiscus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHarness, type WorkerHarness } from '../testing/harness.js';
import { linkAccountInstitutions } from './account-institutions.js';
import {
  fetchBankIcon,
  ICON_MAX_BYTES,
  iconLinks,
  privateAddress,
  refreshBankIcons,
  sameSite,
} from './bank-icons.js';

// Banks as their own institutions, with logos from their own sites (#613). Every site here is
// made up, and answered by a stand-in network: nothing is fetched for real.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const publicDns = async () => ['93.184.216.34'];

/** A stand-in network: what each URL answers, and every URL asked. */
function network(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  const fetchImpl = async (url: string) => {
    asked.push(url);
    return pages[url]?.() ?? new Response(null, { status: 404 });
  };
  return { asked, fetchImpl };
}
const html = (body: string) => () =>
  new Response(body, { headers: { 'content-type': 'text/html' } });
const png =
  (bytes = PNG) =>
  () =>
    new Response(bytes, { headers: { 'content-type': 'image/png' } });

describe('bank icons (#613)', () => {
  it('refuses private and local addresses, and other domains', () => {
    for (const a of [
      '10.0.0.5',
      '127.0.0.1',
      '192.168.1.1',
      '172.20.0.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ]) {
      expect(privateAddress(a), a).toBe(true);
    }
    expect(privateAddress('93.184.216.34')).toBe(false);
    expect(sameSite('www.harbor.example', 'harbor.example')).toBe(true);
    expect(sameSite('static.harbor.example', 'www.harbor.example')).toBe(true);
    expect(sameSite('harbor.example.evil.test', 'harbor.example')).toBe(false);
    expect(sameSite('cdn.other.example', 'harbor.example')).toBe(false);
  });

  it('reads apple-touch-icons first, then PNG icons, from a page’s head', () => {
    expect(
      iconLinks(`<head>
        <link rel="icon" href="/favicon.ico">
        <link rel=icon type="image/png" href="/icon-32.png">
        <link href='/touch.png' rel='apple-touch-icon'>
      </head>`),
    ).toEqual(['/touch.png', '/icon-32.png']);
  });

  it('fetches the icon the bank’s home page names, from its own site', async () => {
    const net = network({
      'https://harbor.example/': html('<link rel="apple-touch-icon" href="/img/touch.png">'),
      'https://harbor.example/img/touch.png': png(),
    });
    const icon = await fetchBankIcon('https://harbor.example', { ...net, resolve: publicDns });
    expect(icon && Buffer.from(icon).equals(Buffer.from(PNG))).toBe(true);
  });

  it('follows a redirect on the bank’s domain, never off it', async () => {
    const moved = (to: string) => () =>
      new Response(null, { status: 301, headers: { location: to } });
    const ok = network({
      'https://harbor.example/': moved('https://www.harbor.example/'),
      'https://www.harbor.example/': html('<link rel="apple-touch-icon" href="/t.png">'),
      'https://www.harbor.example/t.png': png(),
    });
    expect(
      await fetchBankIcon('https://harbor.example', { ...ok, resolve: publicDns }),
    ).not.toBeNull();
    const off = network({
      'https://harbor.example/': html(
        '<link rel="apple-touch-icon" href="https://tracker.example/t.png">',
      ),
      'https://harbor.example/apple-touch-icon.png': moved('https://tracker.example/t.png'),
    });
    expect(
      await fetchBankIcon('https://harbor.example', { ...off, resolve: publicDns }),
    ).toBeNull();
    expect(off.asked.some((u) => u.includes('tracker.example'))).toBe(false);
  });

  it('refuses a site at a private address, an icon too big, and one that isn’t a PNG', async () => {
    const net = network({ 'https://harbor.example/apple-touch-icon.png': png() });
    expect(
      await fetchBankIcon('https://harbor.example', { ...net, resolve: async () => ['10.1.2.3'] }),
    ).toBeNull();
    expect(net.asked).toEqual([]);
    const big = network({
      'https://harbor.example/apple-touch-icon.png': png(
        new Uint8Array(ICON_MAX_BYTES + 1).fill(0x89),
      ),
    });
    expect(
      await fetchBankIcon('https://harbor.example', { ...big, resolve: publicDns }),
    ).toBeNull();
    const ico = network({
      'https://harbor.example/apple-touch-icon.png': () =>
        new Response(new Uint8Array([0, 0, 1, 0])),
    });
    expect(
      await fetchBankIcon('https://harbor.example', { ...ico, resolve: publicDns }),
    ).toBeNull();
  });
});

describe('banks as their own institutions (#613)', { timeout: 60_000 }, () => {
  let h: WorkerHarness;
  beforeAll(async () => {
    h = await startWorkerHarness();
  }, 300_000);
  afterAll(() => h?.close(), 60_000);

  it('points each account at its bank, then finds the bank’s icon once', async () => {
    const connectionId = await h.connection({ provider: 'simplefin', next: null });
    const fidelity = await h.account({
      householdId: h.householdId,
      connectionId,
      providerAccountId: 'acct-1',
      owners: [h.memberId],
    });
    const harbor = await h.account({
      householdId: h.householdId,
      connectionId,
      providerAccountId: 'acct-2',
      owners: [h.memberId],
    });
    const link = (name: string) =>
      withContext(h.worker.db, systemContext(h.householdId), (tx) =>
        linkAccountInstitutions(tx, connectionId, [
          {
            providerAccountId: 'acct-1',
            name: 'Brokerage',
            type: 'investment',
            currency: 'USD',
            institution: { id: 'fidelity.example', name, url: 'https://fidelity.example' },
          },
          {
            providerAccountId: 'acct-2',
            name: 'Checking',
            type: 'depository',
            currency: 'USD',
            institution: { id: 'org-harbor', name: 'Harbor CU' },
          },
        ]),
      );
    expect(await link('Fidelity Investments')).toBe(2);
    const banks = async () =>
      (
        await h.owner.query(
          `SELECT a.id, i.name, i.url FROM accounts a JOIN institutions i ON i.id = a.institution_id
           WHERE a.id = ANY ($1) ORDER BY i.name`,
          [[fidelity, harbor]],
        )
      ).rows;
    expect((await banks()).map((b) => b.name)).toEqual(['Fidelity Investments', 'Harbor CU']);
    // The next sync changes nothing; a rename is kept.
    expect(await link('Fidelity Investments')).toBe(0);
    await link('Fidelity');
    expect((await banks()).map((b) => b.name)).toContain('Fidelity');

    const net = network({
      'https://fidelity.example/': html('<link rel="apple-touch-icon" href="/t.png">'),
      'https://fidelity.example/t.png': png(),
    });
    const job = { db: h.worker.db, householdId: h.householdId, connectionId };
    expect(await refreshBankIcons(job, { ...net, resolve: publicDns })).toEqual({
      found: 1,
      looked: 1,
    });
    // Harbor has no site to ask; Fidelity has its logo, and isn't asked again this month.
    expect(await refreshBankIcons(job, { ...net, resolve: publicDns })).toEqual({
      found: 0,
      looked: 0,
    });
    const [row] = (
      await h.owner.query(
        `SELECT logo_png FROM institutions WHERE provider_institution_id = 'fidelity.example'`,
      )
    ).rows;
    expect(Buffer.from(row.logo_png).equals(Buffer.from(PNG))).toBe(true);
  });
});
