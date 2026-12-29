// SPDX-License-Identifier: AGPL-3.0-or-later

// A treemap's layout (#160): rectangles sized by value, as near square as they'll go (Bruls,
// Huizing and van Wijk's squarified treemaps). Pure, so it's tested without a browser.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A box for each value, in order, filling `into` exactly. Give values largest first, all above 0. */
export function squarify(values: number[], into: Box): Box[] {
  const total = values.reduce((s, v) => s + v, 0);
  if (total <= 0) return [];
  const scale = (into.width * into.height) / total;
  const areas = values.map((v) => v * scale);
  const out: Box[] = [];
  let { x, y, width, height } = into;
  /** How far from square the worst of a row is, laid along a side of this length. */
  const worst = (row: number[], side: number) => {
    const sum = row.reduce((s, a) => s + a, 0);
    const depth = sum / side;
    return Math.max(...row.map((a) => Math.max(a / depth / depth, (depth * depth) / a)));
  };
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(width, height);
    const row = [areas[i]!];
    while (i + row.length < areas.length) {
      const next = [...row, areas[i + row.length]!];
      if (worst(next, side) > worst(row, side)) break;
      row.push(areas[i + row.length]!);
    }
    const sum = row.reduce((s, a) => s + a, 0);
    const depth = side > 0 ? sum / side : 0;
    let along = 0;
    for (const a of row) {
      const length = depth > 0 ? a / depth : 0;
      // A tall box takes rows across its top; a wide one, columns down its left.
      out.push(
        width >= height
          ? { x, y: y + along, width: depth, height: length }
          : { x: x + along, y, width: length, height: depth },
      );
      along += length;
    }
    if (width >= height) {
      x += depth;
      width -= depth;
    } else {
      y += depth;
      height -= depth;
    }
    i += row.length;
  }
  return out;
}

/**
 * The same, keeping what belongs together side by side: each group gets a box, and its members
 * share it. Answers in the order given; what isn't above 0 gets no box.
 */
export function squarifyGroups<T extends { minor: number; group?: string | undefined }>(
  items: T[],
  into: Box,
): { item: T; box: Box }[] {
  const groups = new Map<string, T[]>();
  items.forEach((item, i) => {
    if (item.minor <= 0) return;
    const key = item.group ?? `alone:${i}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  });
  const sum = (xs: T[]) => xs.reduce((s, x) => s + x.minor, 0);
  const ordered = [...groups.values()].sort((a, b) => sum(b) - sum(a));
  return squarify(ordered.map(sum), into).flatMap((box, i) => {
    const members = [...ordered[i]!].sort((a, b) => b.minor - a.minor);
    return squarify(
      members.map((m) => m.minor),
      box,
    ).map((b, k) => ({ item: members[k]!, box: b }));
  });
}
