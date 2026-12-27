// Runs vaultlint over every contract in the backtest and writes the results.
//   npm run backtest             today's rules
//   npm run backtest -- --frozen the rules as they were at 35c07fe, before the unseen hacks were read (see docs/BACKTEST.md)
//   npm run backtest -- cream    one of them
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { check, type Case, type Outcome } from './engine';

type Verdict = 'caught' | 'partly' | 'missed';
type Hacked = Case & {
  date: string;
  lost: string;
  cause: string;
  /** In hand while the rules were being written. */
  seen: boolean;
  /** What the rules said before anything was learned from the others, and what they say now. */
  frozen: Verdict;
  verdict: Verdict;
  /** The findings that point at the cause. */
  expect: string[];
  note?: string;
  sources: string[];
};

const load = (f: string) => JSON.parse(readFileSync(`backtest/${f}.json`, 'utf8'));
const { hacks } = load('cases') as { hacks: Hacked[] };
const live = load('live') as Case[];
const args = process.argv.slice(2);
const frozen = args.includes('--frozen');
const only = args.find((a) => !a.startsWith('-'));

async function main() {
  let wrong = 0;
  const results: Record<string, Outcome> = {};
  const count = (of: Hacked[]) => `${of.filter((c) => (frozen ? c.frozen : c.verdict) === 'caught').length} of ${of.length}`;
  for (const c of hacks.filter((c) => !only || c.id === only)) {
    const o = await check(c);
    results[c.id] = o;
    const got = [...new Set(o.findings.map((f) => `${f.rule} ${f.function}`))];
    const hit = c.expect.filter((e) => got.includes(e));
    const verdict: Verdict = !hit.length ? 'missed' : hit.length < c.expect.length ? 'partly' : 'caught';
    const should = frozen ? c.frozen : c.verdict;
    if (o.errors.length || verdict !== should) wrong++;
    console.log(
      `${verdict.padEnd(7)} ${c.date} ${c.name.padEnd(30)} ${c.lost.padStart(8)} ${o.compiler.padEnd(7)} ${String(o.lines).padStart(6)} lines ${String(o.ms).padStart(5)} ms  ${got.join(', ') || '-'}`,
    );
    if (o.errors.length) console.log(`        ${o.errors[0].slice(0, 200)}`);
    if (verdict !== should) console.log(`        should be ${should}: ${c.expect.join(', ')}`);
  }
  if (!only) console.log(`\n${count(hacks)} hacks; of those the rules had not seen, ${count(hacks.filter((c) => !c.seen))}`);
  console.log('\nlive vaults');
  let lines = 0;
  let quiet = 0;
  for (const c of live.filter((c) => !only || c.id === only)) {
    const o = await check(c);
    results[c.id] = o;
    lines += o.lines;
    if (o.errors.length) wrong++;
    const by = (s: string) => o.findings.filter((f) => f.severity === s).map((f) => `${f.rule} ${f.function ?? ''}`.trim());
    const loud = [...by('critical'), ...by('high')];
    if (!loud.length && !o.errors.length) quiet++;
    console.log(
      `${c.name.padEnd(30)} ${o.compiler.padEnd(7)} ${String(o.lines).padStart(6)} lines ${String(o.ms).padStart(5)} ms  ${loud.join(', ') || '-'}  ${by('medium').length ? `(medium: ${[...new Set(by('medium'))].join(', ')})` : ''}${o.errors.slice(0, 1).join().slice(0, 150)}`,
    );
  }
  if (!only) console.log(`\n${live.length} live vaults, ${lines.toLocaleString('en')} lines, nothing critical or high in ${quiet}`);
  mkdirSync('build', { recursive: true });
  writeFileSync(`build/backtest${frozen ? '-frozen' : ''}.json`, JSON.stringify(results, null, 1));
  // The lines quoted on the website and in the film come from the same sources.
  if (!only && !frozen && spawnSync(process.execPath, ['--import', 'tsx', 'backtest/quotes.mts'], { stdio: 'inherit' }).status) wrong++;
  process.exitCode = wrong ? 1 : 0;
}
main();
