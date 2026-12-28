// What happens after "check": the contract's published source, the real Solidity compiler and
// vaultlint's rules, all in a worker in the visitor's browser. The build puts solc's own script in
// front of this one, which leaves its `Module` in scope.
import wrapper from 'solc/wrapper';
import type { Solc } from '../src/compile-core';
import { compileDeployed, deployedOptions, fetchDeployed, ownFiles } from '../src/deployed';
import { audit, RULES, type Finding } from '../src/detectors';
import { auditLive, fetchLive } from '../src/live';
import type { Settings } from '../src/settings';

declare const Module: unknown;

export interface Lit extends Finding {
  /** The lines around the finding, as [number, text]. */
  around: Array<[number, string]>;
}
export type Answer =
  | { id: number; step: 'source' | 'compiler' | 'reading'; files?: number; name?: string; version?: string }
  | {
      id: number;
      step: 'done';
      name: string;
      address: string;
      proxy?: string;
      compiler: string;
      files: number;
      lines: number;
      ms: number;
      rules: number;
      findings: Lit[];
      quiet: Array<[number, string]>;
      /** The chain is being asked, and there will be more to say. */
      more: boolean;
    }
  | {
      id: number;
      step: 'chain';
      /** Everything again, now with the contracts it asks. */
      findings: Lit[];
      settings: Settings;
      read: string[];
      unread: Array<[string, string]>;
    }
  | { id: number; step: 'asks'; name: string }
  | { id: number; step: 'offline'; message: string }
  | { id: number; step: 'failed'; message: string };

const say = (a: Answer) => (postMessage as (a: Answer) => void)(a);
const OFFICIAL = 'https://binaries.soliditylang.org/bin';
const wrap = wrapper as (m: unknown) => Solc;
let bundled: Solc | undefined;
const older = new Map<string, Promise<Solc>>();

/** A download that gives up when nothing has arrived for a while, not when the connection is merely slow. */
async function grab(url: string, cache?: RequestCache): Promise<ArrayBuffer> {
  const stop = new AbortController();
  let timer = 0;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(), 8000) as unknown as number;
  };
  alive();
  try {
    const reader = (await fetch(url, { signal: stop.signal, cache })).body!.getReader();
    const parts: BlobPart[] = [];
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      parts.push(part.value as BlobPart);
      alive();
    }
    return await new Blob(parts).arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}
/** A browser can be left with half a file in its cache, and wait for the other half forever. */
const fresh = (url: string) => grab(url).catch(() => grab(url, 'no-store'));

let builds: Promise<Array<{ path: string; longVersion: string; sha256: string }>> | undefined;

/** The official build of an older compiler, checked against its published hash before it runs. */
async function release(version: string): Promise<Solc> {
  builds ??= fresh(`${OFFICIAL}/list.json`).then((b) => JSON.parse(new TextDecoder().decode(b)).builds);
  const build = (await builds).find((b) => b.longVersion === version);
  if (!build) throw new Error(`There is no official Solidity build called ${version}.`);
  const bytes = await fresh(`${OFFICIAL}/${build.path}`);
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (`0x${sum}` !== build.sha256) throw new Error('The compiler that arrived is not the one Solidity published.');
  return wrap(new Function(`${new TextDecoder().decode(bytes)}\n;return Module;`)());
}

const compilerFor = async (version: string): Promise<Solc> => {
  if (/^0\.[89]\./.test(version)) {
    bundled ??= wrap(Module);
    return bundled;
  }
  if (!older.has(version)) older.set(version, release(version));
  // One bad download should not spoil the next check.
  return older.get(version)!.catch((e) => {
    older.delete(version);
    builds = undefined;
    throw e;
  });
};

/** A finding with the lines around it. */
const lit = (f: Finding, sources: Record<string, string>): Lit => {
  const lines = (sources[f.file] ?? '').split('\n');
  const from = Math.max(0, f.line - 5);
  return { ...f, around: lines.slice(from, from + 9).map((l, i): [number, string] => [from + 1 + i, l]) };
};

/** Public nodes are free and shared. The source is worth reading without them, and nobody should wait long to find out. */
async function begin(address: string, chain: number) {
  const get = fetch.bind(globalThis);
  const live = fetchLive(address, chain, { get });
  const late = new Promise<undefined>((done) => setTimeout(done, 9000));
  return (await Promise.race([live, late])) ?? { deployed: await fetchDeployed(address, chain, get), chain: undefined, trouble: 'no node answered in time' };
}

/** Something worth reading when there is nothing to point at. */
function sample(sources: Record<string, string>, files: string[]): Array<[number, string]> {
  for (const wanted of [/function _?withdraw\b/, /function totalAssets\b/, /function _?deposit\b/, /^\s*(abstract )?contract /])
    for (const f of files) {
      const lines = sources[f].split('\n');
      const at = lines.findIndex((l) => wanted.test(l));
      if (at >= 0) return lines.slice(at, at + 9).map((l, i) => [at + 1 + i, l]);
    }
  return [];
}

addEventListener('message', async ({ data: { id, address, chain } }: MessageEvent<{ id: number; address: string; chain: number }>) => {
  try {
    say({ id, step: 'source' });
    const { deployed: d, chain: node, trouble } = await begin(address, chain);
    const name = d.name.slice(d.name.lastIndexOf(':') + 1);
    say({ id, step: 'compiler', name, version: d.compiler.split('+')[0] });
    const solc = await compilerFor(d.compiler);
    const files = ownFiles(d);
    say({ id, step: 'reading', name, files: files.length });
    const started = performance.now();
    const result = compileDeployed(solc, d);
    if (result.errors.length) throw new Error(`The compiler could not read it: ${result.errors[0].split('\n')[0]}`);
    const findings = audit(result, files, deployedOptions(d)).map((f) => lit(f, d.sources));
    say({
      id,
      step: 'done',
      name,
      address: d.address,
      proxy: d.proxy,
      compiler: d.compiler.split('+')[0],
      files: files.length,
      lines: files.reduce((n, f) => n + d.sources[f].split('\n').length, 0),
      ms: Math.round(performance.now() - started),
      rules: RULES.length,
      findings,
      quiet: sample(d.sources, files),
      more: !!node,
    });
    if (!node) return say({ id, step: 'offline', message: trouble ?? '' });
    try {
      const more = await auditLive(d, result, {
        chain: node,
        compiler: compilerFor,
        source: async (at, on, implementation) => {
          const other = await fetchDeployed(at, on, fetch.bind(globalThis), implementation);
          say({ id, step: 'asks', name: other.name.slice(other.name.lastIndexOf(':') + 1) });
          // Old contracts need old compilers, 12 MB each: fetched side by side while the first one is read.
          void compilerFor(other.compiler).catch(() => {});
          return other;
        },
      });
      say({
        id,
        step: 'chain',
        findings: more.findings.map((f) => lit(f, more.sources)),
        settings: more.settings,
        read: more.contracts.filter((c) => !c.unread).map((c) => c.name || c.address),
        unread: more.contracts.filter((c) => c.unread).map((c): [string, string] => [c.name || c.address, c.unread!]),
      });
    } catch (e) {
      say({ id, step: 'offline', message: e instanceof Error ? e.message : String(e) });
    }
  } catch (e) {
    say({ id, step: 'failed', message: e instanceof Error ? e.message : String(e) });
  }
});
