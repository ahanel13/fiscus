// SPDX-License-Identifier: AGPL-3.0-or-later
import { Link } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { squarifyGroups } from '../lib/squarify.js';
import { useMoney } from './PeriodChart.js';
import { Measured } from './ReportView.js';

export interface Tile {
  id: string;
  name: string;
  minor: number;
  color: string;
  /** Tiles of one group are drawn together. */
  group?: string;
  /** Goes a level in. */
  onOpen?: () => void;
  /** Or opens its transactions. */
  link?: { to: string; search: Record<string, string> };
}

const HEIGHT = 420;
/** Below this a tile can't be pointed at or read: it's drawn, and is in the table below. */
const TARGET = 24;

/**
 * What a period's spending or income is made of, sized by amount (#160). Tiles are tinted, not
 * filled, so their names read in light and dark. The table below has every one, however small.
 */
export function Treemap({
  tiles,
  currency,
  label,
}: {
  tiles: Tile[];
  currency: string;
  label: string;
}) {
  const money = useMoney(currency);
  const shown = tiles.filter((t) => t.minor > 0);
  const total = shown.reduce((s, t) => s + t.minor, 0);
  if (shown.length === 0) {
    return <p className="py-16 text-center text-sm text-muted">Nothing to draw here.</p>;
  }
  return (
    <div role="group" aria-label={label}>
      <Measured height={HEIGHT}>
        {(width) =>
          squarifyGroups(shown, { x: 0, y: 0, width, height: HEIGHT }).map(
            ({ item: t, box: b }) => {
              const share = `${Math.round((t.minor / total) * 100)}%`;
              const says = `${t.name}, ${money(t.minor)}, ${share}`;
              const w = b.width - 2;
              const h = b.height - 2;
              const usable = w >= TARGET && h >= TARGET;
              const inside = (
                <>
                  {w >= 64 && h >= 26 ? (
                    <span className="block truncate font-medium">{t.name}</span>
                  ) : null}
                  {w >= 78 && h >= 46 ? (
                    <span className="block truncate text-xs">
                      {money(t.minor)}
                      {w >= 130 ? ` · ${share}` : ''}
                    </span>
                  ) : null}
                </>
              );
              const shape = {
                className: clsx(
                  'absolute flex flex-col items-stretch justify-start overflow-hidden rounded-[3px] border-r-2 border-b-2 border-surface px-2 py-1.5 text-left text-sm leading-tight text-fg',
                  usable &&
                    'outline-none hover:brightness-110 focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fg',
                ),
                style: {
                  // In parts of the whole, so paper, which is narrower, has it all.
                  left: `${(b.x / width) * 100}%`,
                  top: b.y,
                  width: `${(b.width / width) * 100}%`,
                  height: b.height,
                  padding: usable ? undefined : 0,
                  backgroundColor: `color-mix(in oklab, ${t.color} 26%, var(--surface))`,
                  borderTop: `3px solid ${t.color}`,
                },
                title: says,
              };
              if (!usable || (!t.onOpen && !t.link)) {
                return (
                  <span key={t.id} aria-hidden={!usable} {...shape}>
                    {usable ? inside : null}
                  </span>
                );
              }
              return t.onOpen ? (
                <button key={t.id} type="button" aria-label={says} onClick={t.onOpen} {...shape}>
                  {inside}
                </button>
              ) : (
                <Link
                  key={t.id}
                  to={t.link!.to}
                  search={t.link!.search}
                  aria-label={says}
                  {...shape}
                >
                  {inside}
                </Link>
              );
            },
          )
        }
      </Measured>
    </div>
  );
}
