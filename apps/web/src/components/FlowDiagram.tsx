// SPDX-License-Identifier: AGPL-3.0-or-later
import { Link } from '@tanstack/react-router';
import { colorOf } from '../lib/flow-report.js';
import { type MoneyFlow, type Placed, placeFlow, ribbon } from '../lib/money-flow.js';
import { useMoney } from './PeriodChart.js';
import { Measured } from './ReportView.js';

const BAR = 10;

/**
 * Where a period's money came from and where it went (#159, reports walkthrough R5): each band as
 * thick as the money in it, both sides coming to the same. The names are links to what's in them,
 * and the lists below have the same numbers.
 */
export function FlowDiagram({
  flow,
  currency,
  linkOf,
}: {
  flow: MoneyFlow;
  currency: string;
  /** Its transactions, for the ends that have any. */
  linkOf: (
    end: Placed,
    side: 'from' | 'to',
  ) => { to: string; search: Record<string, string> } | null;
}) {
  const money = useMoney(currency);
  if (flow.totalMinor === 0) {
    return <p className="py-16 text-center text-sm text-muted">No money moved here.</p>;
  }
  const height = Math.max(320, Math.max(flow.from.length, flow.to.length) * 56);
  const spending = flow.to.filter((e) => e.kind === 'spending');
  const color = (e: Placed) =>
    e.kind === 'spending'
      ? colorOf(e.id === 'small' ? 99 : spending.findIndex((s) => s.id === e.id))
      : e.kind === 'contribution'
        ? 'var(--accent)'
        : e.kind === 'back'
          ? 'var(--muted)'
          : 'var(--positive)';
  return (
    <div role="group" aria-label="Where the money came from, and where it went">
      <Measured height={height}>
        {(width) => {
          const { from, to, bar } = placeFlow(flow, height);
          // Room for the names on both sides; the bands get the rest.
          const names = Math.min(210, Math.max(120, width * 0.24));
          const left = names;
          const right = width - names - BAR;
          const middle = (left + right) / 2;
          const label = (e: Placed, side: 'from' | 'to') => {
            const share = Math.round((e.minor / flow.totalMinor) * 100);
            const link = linkOf(e, side);
            const inside = (
              <>
                <span className="block truncate font-medium">{e.name}</span>
                <span className="block truncate text-xs text-muted">
                  {money(e.minor)} · {share < 1 ? '<1' : share}%
                </span>
              </>
            );
            const place = {
              className: `absolute flex min-h-8 flex-col justify-center text-sm leading-tight ${side === 'from' ? 'text-right' : ''}`,
              style: {
                top: e.y + e.height / 2,
                transform: 'translateY(-50%)',
                width: `${((names - 10) / width) * 100}%`,
                ...(side === 'from' ? { left: 0 } : { right: 0 }),
              },
            };
            return link ? (
              <Link
                key={`${side}${e.id}`}
                to={link.to}
                search={link.search}
                {...place}
                className={`${place.className} hover:underline`}
              >
                {inside}
              </Link>
            ) : (
              <div key={`${side}${e.id}`} {...place}>
                {inside}
              </div>
            );
          };
          return (
            <>
              <svg
                aria-hidden
                // Stretches across, so paper, which is narrower, has all of it.
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                className="absolute inset-0 size-full"
              >
                {from.map((e) => (
                  <g key={e.id} style={{ color: color(e) }}>
                    <path
                      d={ribbon(left + BAR, e.y, middle, e.middle, e.height)}
                      fill="currentColor"
                      opacity={0.28}
                    />
                    <rect
                      x={left}
                      y={e.y}
                      width={BAR}
                      height={Math.max(1, e.height)}
                      rx={2}
                      fill="currentColor"
                    />
                  </g>
                ))}
                {to.map((e) => (
                  <g key={e.id} style={{ color: color(e) }}>
                    <path
                      d={ribbon(middle + BAR, e.middle, right, e.y, e.height)}
                      fill="currentColor"
                      opacity={0.28}
                    />
                    <rect
                      x={right}
                      y={e.y}
                      width={BAR}
                      height={Math.max(1, e.height)}
                      rx={2}
                      fill="currentColor"
                    />
                  </g>
                ))}
                <rect
                  x={middle}
                  y={bar.y}
                  width={BAR}
                  height={bar.height}
                  rx={2}
                  fill="var(--fg)"
                />
              </svg>
              {from.map((e) => label(e, 'from'))}
              {to.map((e) => label(e, 'to'))}
            </>
          );
        }}
      </Measured>
    </div>
  );
}
