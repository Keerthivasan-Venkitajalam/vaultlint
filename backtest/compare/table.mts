// Counts what the four tools said and writes it to results.json, so the tables in docs/COMPARISON.md can be checked.
//   npx tsx backtest/compare/table.mts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { TOOLS, type Alert } from './tools.mts';

const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const verdicts = json('backtest/compare/verdicts.json');
const sets: Record<string, string[]> = {
  hacked: json('backtest/cases.json').hacks.map((c: { id: string }) => c.id),
  live: json('backtest/live.json').map((c: { id: string }) => c.id),
  contests: json('backtest/contests/contests.json').map((c: { id: string }) => c.id),
};
const out: Record<string, unknown> = {};
for (const tool of TOOLS) {
  const caught = Object.values(verdicts[tool] ?? {}).filter((v) => (v as { caught: string }).caught === 'yes').length;
  const row: Record<string, unknown> = { caught };
  for (const [set, ids] of Object.entries(sets)) {
    const per: Record<string, number[]> = {};
    const failed: string[] = [];
    let lines = 0;
    let ms = 0;
    for (const id of ids) {
      const file = `build/compare/${tool}/${id}.json`;
      if (!existsSync(file)) {
        failed.push(id);
        continue;
      }
      const a = json(file) as { alerts: Alert[]; lines: number; ms: number };
      per[id] = ['high', 'medium', 'low'].map((s) => a.alerts.filter((x) => x.severity === s).length);
      lines += a.lines;
      ms += a.ms;
    }
    const all = Object.values(per);
    const n = (i: number) => all.reduce((s, p) => s + p[i], 0);
    const loud = n(0) + n(1);
    const sorted = all.map((p) => p[0] + p[1]).sort((a, b) => a - b);
    row[set] = { read: all.length, failed, lines, high: n(0), medium: n(1), low: n(2), perContract: +(loud / all.length).toFixed(1), median: sorted[sorted.length >> 1], silent: all.filter((p) => !p[0] && !p[1]).length, perThousandLines: +((loud / lines) * 1000).toFixed(1), seconds: +(ms / 1000 / all.length).toFixed(1), per };
    console.log(tool.padEnd(10), set.padEnd(9), `read ${all.length}/${ids.length} high ${n(0)} medium ${n(1)} low ${n(2)} per contract ${(loud / all.length).toFixed(1)} median ${sorted[sorted.length >> 1]} silent ${all.filter((p) => !p[0] && !p[1]).length} per kloc ${((loud / lines) * 1000).toFixed(1)} (${lines} lines) ${(ms / 1000 / all.length).toFixed(1)} s ${failed.join(' ')}`);
  }
  console.log(tool.padEnd(10), 'caught', caught);
  out[tool] = row;
}
writeFileSync('backtest/compare/results.json', `${JSON.stringify(out).replace(/"per":/g, '\n   "per":').replace(/("(hacked|live|contests|vaultlint|slither|aderyn|semgrep)":)/g, '\n $1')}\n`);
