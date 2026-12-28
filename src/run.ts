// One run over one or more projects: check the files, apply the team's settings and baseline, and say what happened.
import { dirname, join, resolve } from 'node:path';
import { BASELINE, compare, identify, readBaseline, writeBaseline } from './baseline';
import { check, type Problem, type Store } from './check';
import { applyRules, CONFIG } from './config';
import type { Finding, Severity } from './detectors';
import { SEVERITIES } from './explain';
import { relativeTo } from './files';
import { changedFiles } from './git';
import type { Target } from './targets';

export interface RunOptions {
  /** Findings and files are named as seen from here. */
  cwd: string;
  include?: string[];
  store?: Store;
  build?: string;
  jobs?: number;
  worker?: URL;
  overlay?: Map<string, string>;
  /** Only what differs from this git reference, and what is built on it. */
  since?: string;
  /** Only what these files (absolute) affect. */
  touched?: string[];
  report?: Severity;
  baseline?: string;
  noBaseline?: boolean;
  writeBaseline?: boolean;
}

/** What a run found, with paths as seen from the current folder. */
export interface Outcome {
  findings: Array<Finding & { id?: string }>;
  files: string[];
  sources: Record<string, string>;
  problems: Problem[];
  compiler: string;
  failOn: Severity | 'none';
  notes: string[];
}

export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
export const atLeast = (threshold: Severity | 'none', severity: Severity) =>
  threshold !== 'none' && SEVERITIES.indexOf(severity) <= SEVERITIES.indexOf(threshold);

/** Files that decide how a project is read. A change in one can change every result. */
export const SETTINGS = new RegExp(`(^|[\\\\/])(foundry\\.toml|remappings\\.txt|hardhat\\.config\\.\\w+|${CONFIG.replace('.', '\\.')})$`);

/** With another version of a package, the code behind the same import is different. git does not see node_modules. */
const LOCKED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|soldeer\.lock)$/;

/** Whether a change in `file` (relative to the project) can change every result: not when it belongs to the project next door. */
const decidesAll = (file: string) => (SETTINGS.test(file) || LOCKED.test(file)) && !/^(\.\.\/)+[^/]+\//.test(file);

/** Runs the checks over `targets` and prepares what is to be said about them. */
export async function auditFiles(targets: Target[], options: RunOptions): Promise<Outcome> {
  const started = performance.now();
  const o: Outcome = { findings: [], files: [], sources: {}, problems: [], compiler: '', failOn: 'high', notes: [] };
  const compilers = new Set<string>();
  const total = { cached: 0, parts: 0, skipped: 0, known: 0, jobs: 1 };
  let vault = false;
  const { cwd, since } = options;
  for (const { project, config, files, skipped } of targets) {
    const { root } = project;
    const changed = options.touched?.map((f) => relativeTo(root, f)) ?? (since === undefined ? undefined : changedFiles(root, since));
    const r = await check(project, files, {
      include: options.include?.map((d) => resolve(cwd, d)),
      overlay: options.overlay,
      store: options.store,
      build: options.build,
      // When the settings change, everything may.
      changed: changed?.some(decidesAll) ? undefined : changed,
      jobs: options.jobs,
      worker: options.worker,
    });
    const show = (file: string) => relativeTo(cwd, resolve(root, file));
    const path = options.baseline
      ? resolve(cwd, options.baseline)
      : config?.baseline
        ? resolve(config.dir, config.baseline)
        : join(config?.dir ?? root, BASELINE);
    const fromBaseline = (file: string) => relativeTo(dirname(path), resolve(root, file));
    const threshold = options.report ?? config?.report ?? 'low';
    const sources = Object.fromEntries(Object.entries(r.sources).map(([f, text]) => [fromBaseline(f), text]));
    const named = applyRules(config, root, r.findings)
      .filter((f) => atLeast(threshold, f.severity))
      .map((f) => ({ ...f, file: fromBaseline(f.file) }));
    let findings = identify(named, sources);
    const checked = r.files.map(fromBaseline);
    if (options.writeBaseline) {
      const n = writeBaseline(path, findings, sources, checked);
      o.notes.push(`Wrote ${relativeTo(cwd, path)} with ${count(n, 'finding')}. Commit it, and later runs report only new ones.`);
      findings = [];
    } else if (!options.noBaseline) {
      const against = compare(readBaseline(path), findings, checked);
      findings = against.fresh;
      total.known += against.known;
      if (against.gone.length)
        o.notes.push(
          `${count(against.gone.length, 'finding')} in ${relativeTo(cwd, path)} ${against.gone.length === 1 ? 'is' : 'are'} gone from the code. --write-baseline takes ${against.gone.length === 1 ? 'it' : 'them'} off the list.`,
        );
    }
    o.findings.push(...findings.map((f) => ({ ...f, file: relativeTo(cwd, resolve(dirname(path), f.file)) })));
    o.files.push(...r.files.map(show));
    for (const [f, text] of Object.entries(r.sources)) o.sources[show(f)] = text;
    o.problems.push(...r.problems.map((p) => ({ ...p, files: p.files.map(show) })));
    if (config?.failOn) o.failOn = config.failOn;
    for (const c of r.compilers) compilers.add(c);
    total.cached += r.cached;
    total.parts += r.parts;
    total.skipped += skipped.length;
    total.jobs = Math.max(total.jobs, r.jobs);
    vault ||= r.vault;
  }
  o.findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  o.compiler = [...compilers].join(', ');
  const seconds = (performance.now() - started) / 1000;
  const how = [
    ...(o.compiler ? [`solc ${o.compiler}`] : []),
    ...(total.jobs > 1 ? [`${total.jobs} side by side`] : []),
    ...(total.cached
      ? [total.cached === total.parts ? 'nothing changed since last time' : `${total.parts - total.cached} of ${total.parts} parts changed since last time`]
      : []),
  ];
  if (since !== undefined && !o.files.length && !o.problems.length) o.notes.push(`No contract is affected by what changed since ${since}.`);
  else o.notes.push(`Checked ${count(o.files.length, 'file')} in ${seconds.toFixed(1)} s${how.length ? ` (${how.join(', ')})` : ''}.`);
  if (total.skipped) o.notes.push(`Left out ${count(total.skipped, 'test, script or mock file')}. Name a file to check it.`);
  if (total.known) o.notes.push(`${count(total.known, 'known finding')} not shown (--no-baseline shows ${total.known === 1 ? 'it' : 'them'}).`);
  if (!vault && o.files.length)
    o.notes.push('None of these files looks like a vault: no share price, no asynchronous requests, no ciphertexts. Most rules had nothing to look at.');
  return o;
}
