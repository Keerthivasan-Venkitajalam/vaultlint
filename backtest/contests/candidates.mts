// Prints, for every finding a linter could reach, the alerts that point into a function the report blames.
//   npx tsx backtest/contests/candidates.mts [tool]
import { readFileSync } from 'node:fs';
import { kept, TOOLS } from '../compare/tools.mts';

const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const parts = json('backtest/contests/contests.json') as Array<{ id: string; project: string }>;
for (const f of json('backtest/contests/findings.json').findings as Array<{ project: string; id: string; class: string; why: string; functions: string[] }>) {
  if (f.class === 'out') continue;
  console.log(`\n### ${f.project.slice(8)} ${f.id} (${f.class}): ${f.why}\n    in ${f.functions.join(', ')}`);
  for (const tool of TOOLS.filter((t) => !process.argv[2] || t === process.argv[2]))
    for (const p of parts.filter((p) => p.project === f.project)) {
      const seen = new Set<string>();
      for (const a of kept(tool, p.id)?.alerts ?? []) {
        const at = [a.fn, ...(a.also ?? []).map((s) => s.split('.')[1]), `(contract ${a.contract})`];
        if (!at.some((s) => s && f.functions.includes(s))) continue;
        const line = `  ${tool.padEnd(9)} ${a.severity.padEnd(6)} ${a.check}  ${a.contract}.${a.fn}:${a.line}  ${a.message.replace(/\s+/g, ' ').slice(0, 260)}`;
        if (!seen.has(line)) console.log(line);
        seen.add(line);
      }
    }
}
