/**
 * Ledger ranges, inclusive at both ends. Coverage is the union of the ranges
 * that were read to their end; whatever a claim needs and that union lacks is a
 * gap, and is reported as one.
 */

/** Joins overlapping and touching ranges, in order. */
export function mergeRanges(ranges) {
  const out = [];
  for (const r of [...ranges].sort((a, b) => a.from - b.from)) {
    if (r.through < r.from) continue;
    const last = out.at(-1);
    if (last && r.from <= last.through + 1) last.through = Math.max(last.through, r.through);
    else out.push({ from: r.from, through: r.through });
  }
  return out;
}

/** The parts of `range` that none of `covered` reaches. */
export function missingFrom(range, covered) {
  const out = [];
  let next = range.from;
  for (const c of mergeRanges(covered)) {
    if (c.through < next) continue;
    if (c.from > range.through) break;
    if (c.from > next) out.push({ from: next, through: c.from - 1 });
    next = c.through + 1;
  }
  if (next <= range.through) out.push({ from: next, through: range.through });
  return out;
}

export const ledgersIn = (ranges) => ranges.reduce((n, r) => n + r.through - r.from + 1, 0);
