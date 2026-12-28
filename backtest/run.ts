// Runs vaultlint over every contract in the backtest and writes the results.
//   npm run backtest             today's rules
//   npm run backtest -- --frozen the rules as they were at 35c07fe, before the unseen hacks were read (see docs/BACKTEST.md)
//   npm run backtest -- cream    one of them
//   npm run backtest -- --code   the code alone, without reading any chain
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
  /** The findings that point at the cause; "setting MARKET" is something read from the chain, not from the code. */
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
// Following contracts and reading settings came after the rules were frozen.
const onChain = !frozen && !args.includes('--code');

/** What the chain adds: rules that fired in the contracts the vault asks, and settings that are wrong. */
async function added(c: Case, o: Outcome) {
  if (!onChain || !c.block || o.errors.length) return undefined;
  const { checkOnChain } = await import('./onchain');
  const from = performance.now();
  try {
    const r = await checkOnChain(c);
    const before = new Set(o.findings.map((f) => `${f.rule} ${f.function}`));
    return {
      ...r,
      ms: Math.round(performance.now() - from),
      findings: r.findings.filter((f) => !before.has(`${f.rule} ${f.function}`)),
      risks: r.readings.filter((x) => x.level === 'risk'),
    };
  } catch (e) {
    return { failed: e instanceof Error ? e.message : String(e) };
  }
}
type Added = Awaited<ReturnType<typeof added>>;

function show(a: Added) {
  if (!a) return;
  if ('failed' in a) return console.log(`        the chain could not be read: ${a.failed?.slice(0, 160)}`);
  const read = a.contracts.filter((x) => !x.unread).length;
  console.log(`        block ${a.block}: ${read} of ${a.contracts.length} contracts it asks were read, ${a.readings.length} settings  ${a.ms} ms`);
  for (const f of a.findings) console.log(`        + ${f.severity} ${f.rule} ${f.function}: ${f.message.slice(0, 230)}`);
  for (const x of a.readings) if (x.level !== 'ok') console.log(`        ${x.level} ${x.id}: ${x.says.slice(0, 230)}`);
}

async function main() {
  let wrong = 0;
  const results: Record<string, Outcome & { onChain?: Added }> = {};
  const alone = { hacks: 0, following: 0, settings: 0 };
  const count = (of: Hacked[]) => `${of.filter((c) => (frozen ? c.frozen : c.verdict) === 'caught').length} of ${of.length}`;
  for (const c of hacks.filter((c) => !only || c.id === only)) {
    const o = await check(c);
    const more = await added(c, o);
    results[c.id] = { ...o, onChain: more };
    const got = [...new Set(o.findings.map((f) => `${f.rule} ${f.function}`))];
    const across = more && 'findings' in more ? more.findings.map((f) => `${f.rule} ${f.function}`) : [];
    const settings = more && 'risks' in more ? more.risks.map((x) => `setting ${x.id}`) : [];
    const hit = c.expect.filter((e) => [...got, ...across, ...settings].includes(e));
    const verdict: Verdict = !hit.length ? 'missed' : hit.length < c.expect.length ? 'partly' : 'caught';
    if (verdict === 'caught') {
      if (hit.every((e) => got.includes(e))) alone.hacks++;
      else if (hit.some((e) => settings.includes(e))) alone.settings++;
      else alone.following++;
    }
    const codeOnly = c.expect.some((e) => !got.includes(e)) ? 'missed' : c.verdict;
    const should = frozen ? c.frozen : onChain ? c.verdict : codeOnly;
    if (o.errors.length || verdict !== should) wrong++;
    console.log(
      `${verdict.padEnd(7)} ${c.date} ${c.name.padEnd(30)} ${c.lost.padStart(8)} ${o.compiler.padEnd(7)} ${String(o.lines).padStart(6)} lines ${String(o.ms).padStart(5)} ms  ${got.join(', ') || '-'}`,
    );
    if (o.errors.length) console.log(`        ${o.errors[0].slice(0, 200)}`);
    if (verdict !== should) console.log(`        should be ${should}: ${c.expect.join(', ')}`);
    show(more);
  }
  if (!only && onChain)
    console.log(`\nfrom the code alone ${alone.hacks}, through the contracts it asks ${alone.following}, from its settings ${alone.settings}`);
  if (!only && (onChain || frozen)) console.log(`${count(hacks)} hacks; of those the rules had not seen, ${count(hacks.filter((c) => !c.seen))}`);
  console.log('\nlive vaults');
  let lines = 0;
  let quiet = 0;
  for (const c of live.filter((c) => !only || c.id === only)) {
    const o = await check(c);
    const more = await added(c, o);
    results[c.id] = { ...o, onChain: more };
    lines += o.lines;
    if (o.errors.length) wrong++;
    const by = (s: string) => o.findings.filter((f) => f.severity === s).map((f) => `${f.rule} ${f.function ?? ''}`.trim());
    const across =
      more && 'findings' in more ? more.findings.filter((f) => ['critical', 'high'].includes(f.severity)).map((f) => `${f.rule} ${f.function}`) : [];
    const loud = [...by('critical'), ...by('high'), ...across];
    if (!loud.length && !o.errors.length) quiet++;
    console.log(
      `${c.name.padEnd(30)} ${o.compiler.padEnd(7)} ${String(o.lines).padStart(6)} lines ${String(o.ms).padStart(5)} ms  ${loud.join(', ') || '-'}  ${by('medium').length ? `(medium: ${[...new Set(by('medium'))].join(', ')})` : ''}${o.errors.slice(0, 1).join().slice(0, 150)}`,
    );
    show(more);
  }
  if (!only) console.log(`\n${live.length} live vaults, ${lines.toLocaleString('en')} lines, nothing critical or high in ${quiet}`);
  mkdirSync('build', { recursive: true });
  writeFileSync(`build/backtest${frozen ? '-frozen' : ''}.json`, JSON.stringify(results, null, 1));
  // The lines quoted on the website and in the film come from the same sources.
  if (!only && !frozen && spawnSync(process.execPath, ['--import', 'tsx', 'backtest/quotes.mts'], { stdio: 'inherit' }).status) wrong++;
  process.exitCode = wrong ? 1 : 0;
}
main();
