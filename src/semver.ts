// Enough of semantic versioning to read `pragma solidity …`.

type Version = [number, number, number];

const parse = (v: string): Version => {
  const [a, b, c] = v.split('.').map(Number);
  return [a, b ?? 0, c ?? 0];
};
const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function comparator(op: string, raw: string, v: Version): boolean {
  const parts = raw.split('.');
  const wild = parts.findIndex((p) => /^[xX*]$/.test(p));
  const known = wild < 0 ? parts.length : wild;
  if (!known) return true;
  const low = parse(parts.slice(0, known).join('.'));
  // The first version after everything that `0.8`, `~0.8.3` or `^0.8.3` stands for.
  const after = (at: number): Version => {
    const next = low.map((n, i) => (i < at ? n : i === at ? n + 1 : 0)) as Version;
    return next;
  };
  if (op === '>=') return compare(v, low) >= 0;
  if (op === '<') return compare(v, low) < 0;
  if (op === '>') return known < 3 ? compare(v, after(known - 1)) >= 0 : compare(v, low) > 0;
  if (op === '<=') return known < 3 ? compare(v, after(known - 1)) < 0 : compare(v, low) <= 0;
  if (op === '^') {
    const first = low.findIndex((n) => n > 0);
    return compare(v, low) >= 0 && compare(v, after(first < 0 ? known - 1 : Math.min(first, known - 1))) < 0;
  }
  if (op === '~') return compare(v, low) >= 0 && compare(v, after(Math.min(1, known - 1))) < 0;
  return known < 3 ? compare(v, low) >= 0 && compare(v, after(known - 1)) < 0 : compare(v, low) === 0;
}

/** Does `version` ("0.8.26") satisfy a pragma's range (">=0.6.0 <0.8.0", "^0.8.4 || ^0.7.0", "0.8.17")? */
export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  return range.split('||').some((part) => {
    const span = /^\s*([\d.]+)\s+-\s+([\d.]+)\s*$/.exec(part);
    if (span) return comparator('>=', span[1], v) && comparator('<=', span[2], v);
    return [...part.matchAll(/([<>]=?|[\^~=])?\s*v?((?:\d+|[xX*])(?:\.(?:\d+|[xX*]))*)/g)].every((m) => comparator(m[1] ?? '=', m[2], v));
  });
}

/** The newest of `versions` that satisfies every range. */
export const newest = (versions: string[], ranges: string[]): string | undefined =>
  versions.filter((v) => ranges.every((r) => satisfies(v, r))).sort((a, b) => compare(parse(b), parse(a)))[0];
