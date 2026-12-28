// vaultlint, Slither, Aderyn and Semgrep on the code of the audit contests.
//   npx tsx backtest/contests/run.mts [tool] [id] [--again]
import { readFileSync } from 'node:fs';
import { ask, TOOLS, type Tool } from '../compare/tools.mts';
import { type Contest, code } from './fetch.mts';

const args = process.argv.slice(2);
const tools = TOOLS.filter((t) => !args.some((a) => (TOOLS as readonly string[]).includes(a)) || args.includes(t));
const only = args.filter((a) => !TOOLS.includes(a as Tool) && !a.startsWith('-'));
for (const c of JSON.parse(readFileSync('backtest/contests/contests.json', 'utf8')) as Contest[]) {
  if (only.length && !only.includes(c.id)) continue;
  const all = await code(c);
  for (const tool of tools) {
    const a = await ask(tool, { id: c.id, code: all, own: c.scope }, args.includes('--again')).catch((e) => ({
      alerts: [],
      ms: 0,
      error: String(e),
      lines: 0,
    }));
    const n = (s: string) => a.alerts.filter((x) => x.severity === s).length;
    console.log(
      `${c.id.padEnd(34)} ${tool.padEnd(9)} ${String(a.lines).padStart(6)} lines ${String(a.ms).padStart(6)} ms  high ${n('high')}  medium ${n('medium')}  low ${n('low')}  ${(a.error ?? '').replace(/\s+/g, ' ').slice(0, 300)}`,
    );
  }
}
