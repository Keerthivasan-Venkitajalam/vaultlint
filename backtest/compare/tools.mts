// Runs vaultlint and the other tools on the same source files and brings their answers into one shape.
// The other tools are not part of this repository; see docs/COMPARISON.md for versions and how to get them:
//   VL_PYTHON   a Python with slither-analyzer in it
//   VL_SEMGREP  the semgrep program
//   VL_ADERYN   the aderyn program
//   VL_DECURITY a clone of github.com/Decurity/semgrep-smart-contracts
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { bundled } from '../../src/compile';
import { compileSources } from '../../src/compile-core';
import type { Deployed } from '../../src/deployed';
import { audit, type AuditOptions } from '../../src/detectors';
import { solcRelease } from '../../src/solc-release';

export interface Alert {
  check: string;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number;
  contract?: string;
  fn?: string;
  message: string;
  /** Every function the alert points into, not only the first. */
  also?: string[];
}
export interface Answer {
  alerts: Alert[];
  ms: number;
  /** Why there is no answer, or only part of one. */
  error?: string;
}
export interface Target {
  id: string;
  code: Deployed;
  /** The files whose alerts count. */
  own: string[];
  options?: AuditOptions;
}
interface Span {
  file: string;
  contract: string;
  fn?: string;
  from: number;
  to: number;
}
interface Prepared {
  dir: string;
  own: string[];
  spans: Span[];
  skip: string[];
  lines: number;
}

export const TOOLS = ['vaultlint', 'slither', 'aderyn', 'semgrep'] as const;
export type Tool = (typeof TOOLS)[number];
const ROOT = resolve('build/compare');

/**
 * Left out of every count. This Semgrep rule looks for statements that do nothing, and with Semgrep 1.190 it takes every
 * "error Name();" for one. Anyone who used the rules would switch it off after the first run.
 */
export const OFF = ['missing-assignment'];
/** The answer kept for a tool and a target, without the rule above. */
export function kept(tool: Tool, id: string): (Answer & { lines: number }) | undefined {
  const file = join(ROOT, tool, `${id}.json`);
  if (!existsSync(file)) return undefined;
  const answer = JSON.parse(readFileSync(file, 'utf8'));
  return { ...answer, alerts: answer.alerts.filter((a: Alert) => !OFF.includes(a.check)) };
}
const python = process.env.VL_PYTHON ?? 'python';

/** The official solc for this system, checked against its published hash. */
async function nativeSolc(version: string): Promise<string> {
  const platform = { win32: 'windows-amd64', linux: 'linux-amd64', darwin: 'macosx-amd64' }[process.platform as 'win32'];
  const dir = join(ROOT, 'solc');
  mkdirSync(dir, { recursive: true });
  const get = async (path: string) => Buffer.from(await (await fetch(`https://binaries.soliditylang.org/${platform}/${path}`)).arrayBuffer());
  const list = join(dir, 'list.json');
  if (!existsSync(list)) writeFileSync(list, await get('list.json'));
  const build = (JSON.parse(readFileSync(list, 'utf8')).builds as Array<{ path: string; longVersion: string; sha256: string }>).find(
    (b) => b.longVersion === version,
  );
  if (!build) throw new Error(`no official build of solc ${version} for ${platform}`);
  const file = join(dir, build.path);
  const bytes = existsSync(file) ? readFileSync(file) : await get(build.path);
  if (`0x${createHash('sha256').update(bytes).digest('hex')}` !== build.sha256) throw new Error(`${build.path} does not match its published hash`);
  if (!existsSync(file)) writeFileSync(file, bytes, { mode: 0o755 });
  if (!file.endsWith('.zip')) return file;
  // Before 0.7.2 the Windows builds are archives.
  const folder = file.slice(0, -4);
  if (!existsSync(join(folder, 'solc.exe'))) spawnSync(python, ['-I', '-m', 'zipfile', '-e', file, folder], { stdio: 'inherit' });
  return join(folder, 'solc.exe');
}

// biome-ignore lint/suspicious/noExplicitAny: solc's AST is untyped JSON.
type Node = any;

/** 0.8.24 knows the instructions of Cancun but does not use them unless told to. */
const evmFor = (version: string) => (/^0\.8\.2[4-9]/.test(version) ? 'cancun' : undefined);

/** Writes the files down, compiles them with the exact compiler, and notes where every function is. */
export async function prepare(t: Target): Promise<Prepared> {
  const dir = join(ROOT, 'work', t.id);
  const note = join(dir, 'prepared.json');
  if (existsSync(note)) return JSON.parse(readFileSync(note, 'utf8'));
  for (const [path, content] of Object.entries(t.code.sources)) {
    if (/(^|\/)\.\.(\/|$)|^\/|:/.test(path)) throw new Error(`${path} would leave its folder`);
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const solc = await nativeSolc(t.code.compiler);
  const input = {
    language: 'Solidity',
    // Everything the contract's own files need, found by the compiler among the files given.
    sources: Object.fromEntries(Object.entries(t.code.sources).map(([path, content]) => [path, { content }])),
    settings: { evmVersion: evmFor(t.code.compiler), remappings: t.code.remappings, outputSelection: { '*': { '*': ['abi'], '': ['ast'] } } },
  };
  const run = spawnSync(solc, ['--standard-json'], { input: JSON.stringify(input), maxBuffer: 1 << 30, encoding: 'utf8' });
  const out = JSON.parse(run.stdout || '{"errors":[{"severity":"error","formattedMessage":"solc gave no answer"}]}');
  const errors = (out.errors ?? []).filter((e: { severity: string }) => e.severity === 'error');
  if (errors.length)
    throw new Error(
      errors
        .map((e: { formattedMessage: string }) => e.formattedMessage)
        .join('\n')
        .slice(0, 2000),
    );
  const spans: Span[] = [];
  for (const file of t.own) {
    const bytes = Buffer.from(t.code.sources[file]);
    const starts = [0];
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) starts.push(i + 1);
    const lineAt = (offset: number) => {
      let n = 0;
      let hi = starts.length - 1;
      while (n < hi) {
        const mid = (n + hi + 1) >> 1;
        if (starts[mid] <= offset) n = mid;
        else hi = mid - 1;
      }
      return n + 1;
    };
    for (const c of (out.sources[file]?.ast?.nodes ?? []) as Node[]) {
      if (c.nodeType !== 'ContractDefinition' && c.nodeType !== 'FunctionDefinition') continue;
      const [cs, cl] = c.src.split(':').map(Number);
      if (c.nodeType === 'ContractDefinition') spans.push({ file, contract: c.name, from: lineAt(cs), to: lineAt(cs + cl) });
      for (const f of (c.nodes ?? [c]) as Node[]) {
        if (f.nodeType !== 'FunctionDefinition' && f.nodeType !== 'ModifierDefinition') continue;
        const [s, l] = f.src.split(':').map(Number);
        spans.push({ file, contract: c === f ? '' : c.name, fn: f.name || f.kind || 'fallback', from: lineAt(s), to: lineAt(s + l) });
      }
    }
  }
  const contracts = [...new Set(spans.map((s) => s.contract))];
  const p: Prepared = {
    dir,
    own: t.own,
    spans,
    skip: contracts.filter((c) => t.options?.skip?.(c)),
    lines: t.own.reduce((n, f) => n + t.code.sources[f].split('\n').length, 0),
  };
  writeFileSync(join(dir, 'solc-output.json'), JSON.stringify(out));
  writeFileSync(join(dir, 'solc-input.json'), JSON.stringify({ version: t.code.compiler.split('+')[0], solc, remappings: t.code.remappings }));
  writeFileSync(note, JSON.stringify(p));
  return p;
}

const place = (p: Prepared, file: string, line: number) => {
  const inside = p.spans.filter((s) => s.file === file && s.from <= line && line <= s.to);
  const fn = inside.find((s) => s.fn);
  return { contract: fn?.contract ?? inside[0]?.contract, fn: fn?.fn };
};
/** Only the contract's own code, and no library contracts pasted into a flattened file. */
const counted = (p: Prepared, alerts: Alert[]) => alerts.filter((a) => p.own.includes(a.file) && !(a.contract && p.skip.includes(a.contract)));
const slash = (s: string) => s.replace(/\\/g, '/').replace(/^\.\//, '');

async function vaultlint(t: Target, p: Prepared): Promise<Answer> {
  const solc = /^0\.[89]\./.test(t.code.compiler) ? bundled : await solcRelease(t.code.compiler);
  const started = performance.now();
  const result = compileSources(
    solc,
    Object.fromEntries(t.own.map((path) => [path, t.code.sources[path]])),
    (path) => (t.code.sources[path] === undefined ? { error: `${path} not found` } : { contents: t.code.sources[path] }),
    { remappings: t.code.remappings },
  );
  const findings = result.errors.length ? [] : audit(result, t.own, t.options);
  return {
    ms: Math.round(performance.now() - started),
    error: result.errors[0]?.slice(0, 500),
    alerts: counted(
      p,
      findings.map((f) => ({
        check: f.rule,
        severity: f.severity === 'critical' ? 'high' : (f.severity as Alert['severity']),
        file: f.file,
        line: f.line,
        ...place(p, f.file, f.line),
        fn: f.function ?? place(p, f.file, f.line).fn,
        message: f.message,
      })),
    ),
  };
}

function slither(_t: Target, p: Prepared): Answer {
  const started = performance.now();
  const out = join(p.dir, 'slither.json');
  const run = spawnSync(python, ['-I', resolve('backtest/compare/slither_run.py'), p.dir, out], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 540_000 });
  const ms = Math.round(performance.now() - started);
  if (run.status !== 0 || !existsSync(out))
    return { alerts: [], ms, error: (run.error?.message ?? run.stderr ?? '').trim().slice(-600) || `exit ${run.status}` };
  const alerts: Alert[] = [];
  for (const r of JSON.parse(readFileSync(out, 'utf8'))) {
    const at = r.elements.map((e: { file: string; line: number }) => ({ file: slash(e.file), line: e.line, ...place(p, slash(e.file), e.line) }));
    const first = at[0] ?? { file: '', line: 0 };
    alerts.push({
      check: r.check,
      severity: r.impact === 'High' ? 'high' : r.impact === 'Medium' ? 'medium' : 'low',
      ...first,
      message: r.description.trim().slice(0, 700),
      also: [...new Set<string>(at.filter((e: Alert) => e.fn).map((e: Alert) => `${e.contract}.${e.fn}`))],
    });
  }
  return { ms, alerts: counted(p, alerts) };
}

function aderyn(t: Target, p: Prepared): Answer {
  const { solc, remappings } = JSON.parse(readFileSync(join(p.dir, 'solc-input.json'), 'utf8'));
  // Aderyn reads a project the way Foundry does. A file name without "./" is looked for from the root.
  const run = (dir: string, maps: string[]) => {
    const evm = evmFor(t.code.compiler);
    writeFileSync(
      join(dir, 'foundry.toml'),
      `[profile.default]\nsrc = "."\nlibs = []\nauto_detect_remappings = false\nauto_detect_solc = false\noffline = true\n${evm ? `evm_version = "${evm}"\n` : ''}solc = ${JSON.stringify(slash(solc))}\nremappings = ${JSON.stringify([...new Set(maps)])}\n`,
    );
    const out = join(dir, 'aderyn.json');
    rmSync(out, { force: true });
    const r = spawnSync(process.env.VL_ADERYN ?? 'aderyn', ['.', '-o', 'aderyn.json', '--skip-update-check', '--skip-cloc'], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      timeout: 300_000,
    });
    const said = `${r.stdout}\n${r.stderr}`;
    return r.status === 0 && existsSync(out)
      ? { report: JSON.parse(readFileSync(out, 'utf8')), said }
      : { said: said.slice(said.search(/Compilation Error|Error making|Panic|error/)).trim() || `exit ${r.status}` };
  };
  const tops = readdirSync(p.dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !['out', 'cache'].includes(d.name));
  const started = performance.now();
  const { report, said } = run(p.dir, [...remappings, ...tops.map((d) => `${d.name}/=${d.name}/`)]);
  const ms = Math.round(performance.now() - started);
  if (!report) return { alerts: [], ms, error: said.slice(0, 600) };
  const alerts: Alert[] = [];
  for (const [key, severity] of [
    ['high_issues', 'high'],
    ['low_issues', 'low'],
  ] as const)
    for (const issue of report[key]?.issues ?? [])
      for (const i of issue.instances) {
        const file = slash(i.contract_path);
        alerts.push({
          check: issue.detector_name,
          severity,
          file,
          line: i.line_no,
          ...place(p, file, i.line_no),
          message: `${issue.title}. ${issue.description}`.slice(0, 700),
        });
      }
  return { ms, alerts: counted(p, alerts) };
}

function semgrep(_t: Target, p: Prepared): Answer {
  const started = performance.now();
  const rules = join(process.env.VL_DECURITY ?? 'semgrep-smart-contracts', 'solidity/security');
  const run = spawnSync(
    process.env.VL_SEMGREP ?? 'semgrep',
    ['scan', '--config', resolve(rules), '--json', '--metrics=off', '--disable-version-check', '--no-git-ignore', '-j', '2', ...p.own],
    { cwd: p.dir, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 540_000, env: { ...process.env, PYTHONUTF8: '1', SEMGREP_SEND_METRICS: 'off' } },
  );
  const ms = Math.round(performance.now() - started);
  if (!run.stdout?.startsWith('{')) return { alerts: [], ms, error: (run.stderr ?? '').trim().slice(-600) || run.error?.message || `exit ${run.status}` };
  const report = JSON.parse(run.stdout);
  return {
    ms,
    error: report.errors?.length ? `${report.errors.length} parts could not be read, e.g. ${String(report.errors[0].message).slice(0, 200)}` : undefined,
    alerts: counted(
      p,
      report.results.map((r: { check_id: string; path: string; start: { line: number }; extra: { severity: string; message: string } }) => ({
        check: r.check_id.split('.').pop()!,
        severity: r.extra.severity === 'ERROR' ? 'high' : r.extra.severity === 'WARNING' ? 'medium' : 'low',
        file: slash(r.path),
        line: r.start.line,
        ...place(p, slash(r.path), r.start.line),
        message: r.extra.message.trim(),
      })),
    ),
  };
}

/** One tool on one target; answers are kept in build/compare/<tool>. */
export async function ask(tool: Tool, t: Target, again = false): Promise<Answer & { lines: number }> {
  const file = join(ROOT, tool, `${t.id}.json`);
  if (!again && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const p = await prepare(t);
  const answer = { lines: p.lines, ...(await { vaultlint, slither, aderyn, semgrep }[tool](t, p)) };
  // A tool that said nothing because something went wrong is asked again next time.
  if (answer.error && !answer.alerts.length) return answer;
  mkdirSync(join(ROOT, tool), { recursive: true });
  writeFileSync(file, JSON.stringify(answer, null, 1));
  return answer;
}
