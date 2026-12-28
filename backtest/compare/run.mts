// vaultlint, Slither, Aderyn and Semgrep on the 28 hacked and 22 live vaults of the backtest.
//   npx tsx backtest/compare/run.mts [tool] [id]
import { readFileSync } from 'node:fs';
import { deployedOptions, ownFiles } from '../../src/deployed';
import { source, type Case } from '../engine';
import { ask, TOOLS, type Tool } from './tools.mts';

const args = process.argv.slice(2);
const tools = TOOLS.filter((t) => !args.some((a) => (TOOLS as readonly string[]).includes(a)) || args.includes(t));
const only = args.filter((a) => !TOOLS.includes(a as Tool) && !a.startsWith('-'));
const load = (f: string) => JSON.parse(readFileSync(`backtest/${f}.json`, 'utf8'));
const cases = [...load('cases').hacks, ...load('live')] as Case[];
for (const c of cases.filter((c) => !only.length || only.includes(c.id))) {
  const code = await source(c);
  for (const tool of tools) {
    const a = await ask(tool, { id: c.id, code, own: ownFiles(code), options: deployedOptions(code) }, args.includes('--again')).catch((e) => ({
      alerts: [],
      ms: 0,
      error: String(e),
      lines: 0,
    }));
    const n = (s: string) => a.alerts.filter((x) => x.severity === s).length;
    console.log(
      `${c.id.padEnd(28)} ${tool.padEnd(9)} ${String(a.lines).padStart(6)} lines ${String(a.ms).padStart(6)} ms  high ${n('high')}  medium ${n('medium')}  low ${n('low')}  ${(a.error ?? '').replace(/\s+/g, ' ').slice(0, 220)}`,
    );
  }
}
