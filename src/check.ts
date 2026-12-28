// Checks the files of a project: finds what has to be compiled, compiles only what changed since
// last time, in parallel when there is enough of it, and keeps going when one part cannot be read.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { bundled, bundledVersion } from './compile';
import { compileSources, relaxPragma } from './compile-core';
import { audit, type Finding } from './detectors';
import { suggestFix } from './fixes';
import { Files, missingHint } from './imports';
import type { Project } from './project';
import { satisfies } from './semver';
import { pickRelease, solcRelease } from './solc-release';

/** Everything one compile needs, so that it can run anywhere. */
export interface Job {
  groups: string[][];
  units: Record<string, string>;
  remappings: string[];
  /** An official release ("0.7.6+commit.7338295f"), when the bundled compiler cannot read the code. */
  solc?: string;
}

export interface GroupResult {
  findings: Finding[];
  errors: string[];
}

export async function runJob(job: Job): Promise<GroupResult[]> {
  const run = async (groups: string[][]): Promise<GroupResult[]> => {
    const files = groups.flat();
    let errors: string[];
    try {
      const result = compileSources(
        job.solc ? await solcRelease(job.solc) : bundled,
        Object.fromEntries(files.map((f) => [f, job.units[f]])),
        (path) => (job.units[path] === undefined ? { error: `File not found: ${path}` } : { contents: job.units[path] }),
        { remappings: job.remappings },
      );
      errors = result.errors;
      if (!errors.length) {
        const findings = audit(result, files);
        return groups.map((g) => ({ findings: findings.filter((f) => g.includes(f.file)), errors: [] }));
      }
    } catch (e) {
      errors = [(e as Error).message];
    }
    // One broken file should not hide what is wrong in the others.
    if (groups.length === 1) return [{ findings: [], errors }];
    const alone: GroupResult[] = [];
    for (const g of groups) alone.push(...(await run([g])));
    return alone;
  };
  return run(job.groups);
}

/** Earlier results, by a key made of everything they depend on. */
export interface Store {
  get(key: string): Finding[] | undefined;
  set(key: string, findings: Finding[]): void;
}

export function memoryStore(): Store {
  const all = new Map<string, Finding[]>();
  return { get: (k) => all.get(k), set: (k, v) => all.set(k, v) };
}

const KEEP = 400;

export function diskStore(dir: string): Store {
  return {
    get(key) {
      try {
        return JSON.parse(readFileSync(join(dir, `${key}.json`), 'utf8'));
      } catch {
        return undefined;
      }
    },
    // A cache that cannot be written is only slower.
    set(key, findings) {
      try {
        mkdirSync(dir, { recursive: true });
        const old = readdirSync(dir);
        if (old.length >= KEEP) {
          const byAge = old.map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs })).sort((a, b) => a.at - b.at);
          for (const { f } of byAge.slice(0, KEEP / 4)) rmSync(join(dir, f), { force: true });
        }
        writeFileSync(join(dir, `${key}.json`), JSON.stringify(findings));
      } catch {}
    },
  };
}

export interface Problem {
  /** Files that were not checked because of it. */
  files: string[];
  message: string;
  /** What is in the way: a file or library that is not there, the compiler that is needed, or the code itself. */
  kind: 'missing' | 'compiler' | 'code';
}

export interface CheckOptions {
  /** Extra library folders (absolute). */
  include?: string[];
  overlay?: Map<string, string>;
  store?: Store;
  /** Changes with every version of the rules, so that old results are not reused. */
  build?: string;
  /** Only files that these paths (relative to the root) can affect. */
  changed?: string[];
  jobs?: number;
  /** A script that answers a Job with GroupResult[], for more than one job at a time. */
  worker?: URL;
}

export interface CheckResult {
  findings: Finding[];
  /** The files that were looked at. */
  files: string[];
  sources: Record<string, string>;
  problems: Problem[];
  compilers: string[];
  /** Whether any of the files looks like a vault at all. */
  vault: boolean;
  parts: number;
  cached: number;
  jobs: number;
}

const inWorker = (worker: URL, job: Job): Promise<GroupResult[]> =>
  new Promise((done, failed) => {
    const w = new Worker(worker, { workerData: { vaultlint: job } });
    w.once('message', done);
    w.once('error', failed);
    w.once('exit', (code) => failed(new Error(`a worker stopped with code ${code}`)));
  });

const readable8 = (range: string) => Array.from({ length: Number(bundledVersion.split('.')[2]) + 1 }, (_, i) => `0.8.${i}`).some((v) => satisfies(v, range));

interface Part {
  files: string[];
  closure: string[];
  solc?: string;
  key: string;
}

export async function check(project: Project, targets: string[], options: CheckOptions = {}): Promise<CheckResult> {
  const files = new Files(project, options.include, options.overlay);
  const known = targets.filter((t) => files.unit(t));
  const problems: Problem[] = targets.filter((t) => !known.includes(t)).map((t) => ({ files: [t], message: `${t} does not exist.`, kind: 'missing' }));

  // What a change can affect: the changed files, and everything that is built on them.
  const reach = new Map(known.map((t) => [t, files.closure([t])]));
  const { changed } = options;
  const touches = (n: string) => changed!.some((c) => n === c || n.startsWith(`${c}/`));
  const wanted = changed ? known.filter((t) => [...reach.get(t)!].some(touches)) : known;

  // Files with a missing import cannot be compiled, and neither can what depends on them.
  const broken = new Map(files.missing.map((m) => [`${m.file}|${m.path}`, m]));
  const lost = new Set<string>();
  // One message for all that has the same remedy: an uninstalled library is one problem, not forty.
  const byHint = new Map<string, { at: string; path: string; names: Set<string>; files: Set<string> }>();
  for (const m of broken.values()) {
    const hit = known.filter((t) => reach.get(t)!.has(m.file));
    for (const t of hit) lost.add(t);
    const inScope = hit.filter((t) => wanted.includes(t));
    if (!inScope.length) continue;
    const hint = missingHint(project, files.meant(m.path, m.file), m.path, m.file);
    const group = byHint.get(hint) ?? { at: `${m.file}:${m.line}`, path: m.path, names: new Set(), files: new Set() };
    byHint.set(hint, group);
    group.names.add(m.path);
    for (const f of inScope) group.files.add(f);
  }
  for (const [hint, { at, path, names, files: hit }] of byHint) {
    const more = names.size > 1 ? ` ${names.size - 1} more import${names.size === 2 ? ' is' : 's are'} missing in the same way.` : '';
    problems.push({ files: [...hit].sort(), message: `${at} imports "${path}", and there is no such file.${more}\n${hint}`, kind: 'missing' });
  }

  const isWanted = new Set(wanted);
  const parts: Part[] = [];
  for (const group of files.groups(known.filter((t) => !lost.has(t)))) {
    if (!group.some((f) => isWanted.has(f))) continue;
    const closure = [...files.closure(group)].sort();
    const ranges = closure.flatMap((n) => files.units.get(n)!.scan.pragmas);
    let solc: string | undefined;
    if (!ranges.every(readable8)) {
      try {
        solc = await pickRelease(ranges, project.solc);
      } catch (e) {
        problems.push({ files: group, message: `${group[0]} needs a compiler older than 0.8. ${(e as Error).message}`, kind: 'compiler' });
        continue;
      }
      if (!solc) {
        problems.push({
          files: group,
          message: `No Solidity version fits every pragma behind ${group[0]}: ${[...new Set(ranges)].join(', ')}.`,
          kind: 'compiler',
        });
        continue;
      }
    }
    const depends = [options.build, solc ?? bundledVersion, group, files.remappingsFor(closure), closure.map((n) => [n, files.units.get(n)!.hash])];
    parts.push({ files: group, closure, solc, key: createHash('sha256').update(JSON.stringify(depends)).digest('hex').slice(0, 40) });
  }

  const results = new Map<Part, GroupResult>();
  let cached = 0;
  for (const p of parts) {
    const findings = options.store?.get(p.key);
    if (!findings) continue;
    results.set(p, { findings, errors: [] });
    cached++;
  }

  const jobOf = (some: Part[], solc = some[0].solc): Job => {
    const names = [...new Set(some.flatMap((p) => p.closure))];
    const text = (n: string) => {
      const u = files.units.get(n)!;
      return solc || u.scan.pragmas.every((r) => satisfies(bundledVersion, r)) ? u.content : relaxPragma(u.content);
    };
    return { groups: some.map((p) => p.files), units: Object.fromEntries(names.map((n) => [n, text(n)])), remappings: files.remappingsFor(names), solc };
  };

  // Parts are spread over a few compiles, largest first; one compile is quicker than many small ones.
  const todo = parts.filter((p) => !results.has(p)).sort((a, b) => b.closure.length - a.closure.length);
  const size = new Set(todo.flatMap((p) => p.closure)).size;
  // Each compiler takes about 400 MB and compiles shared libraries again. On real projects two saved about a tenth, four nothing.
  const useful = Math.min(2, availableParallelism() - 1, Math.floor(freemem() / 700e6), Math.floor(size / 40));
  const jobs = options.worker ? Math.max(1, Math.min(options.jobs ?? useful, todo.length)) : 1;
  const bins: Part[][] = [];
  for (const solc of new Set(todo.map((p) => p.solc))) {
    const same = todo.filter((p) => p.solc === solc);
    const mine: Array<{ parts: Part[]; units: Set<string> }> = Array.from({ length: Math.min(jobs, same.length) }, () => ({ parts: [], units: new Set() }));
    for (const p of same) {
      const into = mine.reduce((least, b) => (b.units.size < least.units.size ? b : least));
      into.parts.push(p);
      for (const n of p.closure) into.units.add(n);
    }
    bins.push(...mine.map((b) => b.parts));
  }
  const queue = [...bins];
  const drain = async () => {
    for (let bin = queue.shift(); bin; bin = queue.shift()) {
      const job = jobOf(bin);
      const out = await (jobs > 1 ? inWorker(options.worker!, job).catch(() => runJob(job)) : runJob(job));
      for (const [i, p] of bin.entries()) results.set(p, out[i]);
    }
  };
  await Promise.all(Array.from({ length: jobs }, drain));

  for (const p of todo) {
    let r = results.get(p)!;
    // The newest compiler reads nearly all 0.8 code. When it does not, the project's own version may.
    if (r.errors.length && !p.solc && project.solc.some((v) => v !== bundledVersion)) {
      const exact = await pickRelease(
        project.solc.length === 1 ? [project.solc[0]] : p.closure.flatMap((n) => files.units.get(n)!.scan.pragmas),
        project.solc,
      ).catch(() => undefined);
      const [again] = exact ? await runJob(jobOf([p], exact)) : [];
      if (again && !again.errors.length) {
        p.solc = exact;
        r = again;
        results.set(p, r);
      }
    }
    if (r.errors.length) problems.push({ files: p.files, message: r.errors.map((e) => e.trim()).join('\n'), kind: 'code' });
    else options.store?.set(p.key, r.findings);
  }

  const failed = new Set(problems.flatMap((p) => p.files));
  const looked = wanted.filter((t) => !failed.has(t));
  const sources = Object.fromEntries(looked.map((t) => [t, files.units.get(t)!.content]));
  const findings = [...results.values()]
    .flatMap((r) => r.findings)
    .filter((f) => sources[f.file] !== undefined)
    .map((f) => {
      const fix = suggestFix(f, sources[f.file]);
      return fix ? { ...f, fix } : f;
    });
  return {
    findings,
    files: looked,
    sources,
    problems,
    compilers: [...new Set(parts.map((p) => p.solc ?? bundledVersion))],
    vault: known.some((t) => files.units.get(t)!.scan.vault),
    parts: parts.length,
    cached,
    jobs,
  };
}
