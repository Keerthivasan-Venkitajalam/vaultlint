// Prints, for every hack, the alerts that point into a function that caused the loss. Whether an alert is about the
// mistake is then decided by reading it, and written down in verdicts.json.
import { existsSync, readFileSync } from 'node:fs';
import { TOOLS, type Alert } from './tools.mts';

const { cases } = JSON.parse(readFileSync('backtest/compare/judging.json', 'utf8')) as { cases: Record<string, { functions: string[]; reason: string }> };
const [only, tool] = process.argv.slice(2);
for (const [id, c] of Object.entries(cases)) {
  if (only && only !== 'all' && only !== id) continue;
  console.log(`\n### ${id}: ${c.reason}\n    in ${c.functions.join(', ')}`);
  for (const t of TOOLS.filter((t) => !tool || t === tool)) {
    const file = `build/compare/${t}/${id}.json`;
    if (!existsSync(file)) continue;
    const seen = new Set<string>();
    for (const a of JSON.parse(readFileSync(file, 'utf8')).alerts as Alert[]) {
      const at = [a.fn, ...(a.also ?? []).map((f) => f.split('.')[1])];
      if (!at.some((f) => f && c.functions.includes(f))) continue;
      const line = `  ${t.padEnd(9)} ${a.severity.padEnd(6)} ${a.check}  ${a.contract}.${a.fn}:${a.line}  ${a.message.replace(/\s+/g, ' ').slice(0, 260)}`;
      if (!seen.has(line)) console.log(line);
      seen.add(line);
    }
  }
}
