// Counts what the four tools said and writes it to results.json, so the tables in docs/COMPARISON.md can be checked.
//   npx tsx backtest/compare/table.mts
import { readFileSync, writeFileSync } from 'node:fs';
import { kept, TOOLS } from './tools.mts';

const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const verdicts = json('backtest/compare/verdicts.json');
const contests = json('backtest/contests/verdicts.json');
const hacks = json('backtest/cases.json').hacks as Array<{ id: string; seen: boolean; frozen: string }>;
const sets: Record<string, string[]> = {
  hacked: hacks.map((c) => c.id),
  live: json('backtest/live.json').map((c: { id: string }) => c.id),
  contests: json('backtest/contests/contests.json').map((c: { id: string }) => c.id),
};
const out: Record<string, unknown> = {};
for (const tool of TOOLS) {
  const caught = Object.values(verdicts[tool] ?? {}).filter((v) => (v as { caught: string }).caught === 'yes').length;
  // The nineteen hacks that vaultlint's rules had not seen. For vaultlint that is what the frozen rules said.
  const unseen = hacks.filter((c) => !c.seen && (tool === 'vaultlint' ? c.frozen === 'caught' : verdicts[tool]?.[c.id]?.caught === 'yes')).length;
  const row: Record<string, unknown> = { caught, unseen };
  for (const [set, ids] of Object.entries(sets)) {
    const per: Record<string, number[]> = {};
    const failed: string[] = [];
    let lines = 0;
    let ms = 0;
    for (const id of ids) {
      const a = kept(tool, id);
      if (!a) {
        failed.push(id);
        continue;
      }
      per[id] = ['high', 'medium', 'low'].map((s) => a.alerts.filter((x) => x.severity === s).length);
      lines += a.lines;
      ms += a.ms;
    }
    const all = Object.values(per);
    const n = (i: number) => all.reduce((s, p) => s + p[i], 0);
    const loud = n(0) + n(1);
    const sorted = all.map((p) => p[0] + p[1]).sort((a, b) => a - b);
    row[set] = {
      read: all.length,
      failed: failed.join(' '),
      lines,
      high: n(0),
      medium: n(1),
      low: n(2),
      perContract: +(loud / all.length).toFixed(1),
      median: sorted[sorted.length >> 1],
      silent: all.filter((p) => !p[0] && !p[1]).length,
      perThousandLines: +((loud / lines) * 1000).toFixed(1),
      seconds: +(ms / 1000 / all.length).toFixed(1),
      // High, medium and low, for each contract.
      per: Object.fromEntries(Object.entries(per).map(([id, p]) => [id, p.join(' ')])),
    };
    console.log(
      tool.padEnd(10),
      set.padEnd(9),
      `read ${all.length}/${ids.length} high ${n(0)} medium ${n(1)} low ${n(2)} per contract ${(loud / all.length).toFixed(1)} median ${sorted[sorted.length >> 1]} silent ${all.filter((p) => !p[0] && !p[1]).length} per kloc ${((loud / lines) * 1000).toFixed(1)} (${lines} lines) ${(ms / 1000 / all.length).toFixed(1)} s ${failed.join(' ')}`,
    );
  }
  // Read by hand: how many of the high and medium alerts on the contests had nothing to change behind them.
  const read = (contests.alerts[tool] ?? []) as Array<{ verdict: string }>;
  const share = read.filter((a) => a.verdict === 'nothing').length / read.length;
  const c = row.contests as { perThousandLines: number };
  const found = Object.keys(contests.found[tool] ?? {});
  row.found = found.join(', ');
  row.falseAlarms = { read: read.length, share: +share.toFixed(2), perThousandLines: +(share * c.perThousandLines).toFixed(1) };
  console.log(
    tool.padEnd(10),
    'caught',
    caught,
    'of 28,',
    unseen,
    'of the',
    hacks.filter((c) => !c.seen).length,
    'unseen, found',
    found.length,
    'findings, false alarms',
    row.falseAlarms,
  );
  out[tool] = row;
}
writeFileSync('backtest/compare/results.json', `${JSON.stringify(out, null, 2)}\n`);
