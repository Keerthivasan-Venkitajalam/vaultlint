// The alerts that are read by hand: every high and medium one of vaultlint, and 40 of each other tool, drawn with a fixed seed.
//   npx tsx backtest/contests/sample.mts [tool]
import { existsSync, readFileSync } from 'node:fs';
import { TOOLS, type Alert } from '../compare/tools.mts';

/** mulberry32, so that everyone draws the same 40. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sample(tool: (typeof TOOLS)[number], ids: string[], size = 40): Array<Alert & { id: string }> {
  const all: Array<Alert & { id: string }> = [];
  for (const id of ids) {
    const file = `build/compare/${tool}/${id}.json`;
    if (!existsSync(file)) continue;
    const alerts = JSON.parse(readFileSync(file, 'utf8')).alerts as Alert[];
    all.push(...alerts.filter((a) => a.severity !== 'low').map((a) => ({ ...a, id })));
  }
  const key = (a: Alert & { id: string }) => [a.id, a.file, String(a.line).padStart(6, '0'), a.check, a.message].join('|');
  all.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  if (tool === 'vaultlint' || all.length <= size) return all;
  const next = random(2026);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, size);
}

if (process.argv[1]?.endsWith('sample.mts')) {
  const ids = JSON.parse(readFileSync('backtest/contests/contests.json', 'utf8')).map((c: { id: string }) => c.id);
  for (const tool of TOOLS.filter((t) => !process.argv[2] || t === process.argv[2]))
    sample(tool, ids).forEach((a, i) => console.log(`${tool} ${i + 1} ${a.id.slice(8)} ${a.severity} ${a.check} ${a.file}:${a.line} ${a.contract}.${a.fn} | ${a.message.replace(/\s+/g, ' ').slice(0, 330)}`));
}
