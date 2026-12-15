// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import activity from '../../../../packages/shared/src/imports/fixtures/fidelity-activity.csv?raw';
import positions from '../../../../packages/shared/src/imports/fixtures/fidelity-positions.csv?raw';
import qfx from '../../../../packages/shared/src/imports/fixtures/brokerage.qfx?raw';
import { bodyOf, ImportStatementForm, readFiles } from './import-statement.js';

// The shared package's made-up files in each brokerage's layout.
const fixtures: Record<string, string> = {
  'fidelity-positions.csv': positions,
  'fidelity-activity.csv': activity,
  'brokerage.qfx': qfx,
};
const file = (name: string) => new File([fixtures[name]!], name);

describe('import a statement (#142)', () => {
  it('joins Fidelity’s positions and activity files into one account per number', async () => {
    const s = await readFiles(
      [file('fidelity-positions.csv'), file('fidelity-activity.csv')],
      '2026-12-14',
    );
    const individual = s.accounts.find((a) => a.key === 'fidelity-2222')!;
    expect(individual.positions).toHaveLength(2);
    expect(individual.activity.length).toBeGreaterThan(0);
    expect(individual.asOf).toBe('2026-12-12');
    const body = bodyOf(individual);
    expect(Object.keys(body).sort()).toEqual(['activity', 'asOf', 'cashMinor', 'positions']);
    expect(JSON.stringify(body)).not.toContain('fidelity-2222');
  });

  it('reads a QFX download by its contents', async () => {
    const s = await readFiles([file('brokerage.qfx')], '2026-12-14');
    expect(s.format).toBe('ofx');
    expect(s.accounts.map((a) => a.mask)).toEqual(['5432']);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('previews what the file would do as soon as it’s read', async () => {
    const sent: { url: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/csrf')) {
        return new Response(JSON.stringify({ data: { csrfToken: 't' } }));
      }
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(
        JSON.stringify({
          data: {
            dryRun: true,
            from: '2026-11-03',
            to: '2026-12-10',
            added: 9,
            skipped: 0,
            replaced: 0,
            opening: [],
            closing: [],
            problems: [],
          },
        }),
      );
    });
    const { container } = render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ImportStatementForm, {
          householdId: 'hh',
          accountId: 'acc',
          onDone: () => {},
          onCancel: () => {},
        }),
      ),
    );
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file('brokerage.qfx')] } });
    expect(await screen.findByText(/9 transactions/)).toBeInTheDocument();
    expect(sent[0]!.url).toContain('/accounts/acc/statement?dryRun=true');
    expect((sent[0]!.body as { activity: unknown[] }).activity).toHaveLength(9);
  });
});
