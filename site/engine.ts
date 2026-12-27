// What happens after "check": the contract's published source, the real Solidity compiler and
// vaultlint's rules, all in a worker in the visitor's browser. The build puts solc's own script in
// front of this one, which leaves its `Module` in scope.
import wrapper from 'solc/wrapper';
import type { Solc } from '../src/compile-core';
import { compileDeployed, deployedOptions, fetchDeployed, ownFiles } from '../src/deployed';
import { audit, RULES, type Finding } from '../src/detectors';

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
    }
  | { id: number; step: 'failed'; message: string };

const say = (a: Answer) => (postMessage as (a: Answer) => void)(a);
const OFFICIAL = 'https://binaries.soliditylang.org/bin';
const wrap = wrapper as (m: unknown) => Solc;
let bundled: Solc | undefined;
const older = new Map<string, Promise<Solc>>();

/** The official build of an older compiler, checked against its published hash before it runs. */
async function release(version: string): Promise<Solc> {
  const { builds } = (await (await fetch(`${OFFICIAL}/list.json`)).json()) as { builds: Array<{ path: string; longVersion: string; sha256: string }> };
  const build = builds.find((b) => b.longVersion === version);
  if (!build) throw new Error(`There is no official Solidity build called ${version}.`);
  const bytes = await (await fetch(`${OFFICIAL}/${build.path}`)).arrayBuffer();
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (`0x${sum}` !== build.sha256) throw new Error('The compiler that arrived is not the one Solidity published.');
  return wrap(new Function(`${new TextDecoder().decode(bytes)}\n;return Module;`)());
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
    const d = await fetchDeployed(address, chain, fetch.bind(globalThis));
    const name = d.name.slice(d.name.lastIndexOf(':') + 1);
    const recent = /^0\.[89]\./.test(d.compiler);
    say({ id, step: 'compiler', name, version: d.compiler.split('+')[0] });
    if (!recent && !older.has(d.compiler)) older.set(d.compiler, release(d.compiler));
    bundled ??= wrap(Module);
    const solc = recent ? bundled : await older.get(d.compiler)!;
    const files = ownFiles(d);
    say({ id, step: 'reading', name, files: files.length });
    const started = performance.now();
    const result = compileDeployed(solc, d);
    if (result.errors.length) throw new Error(`The compiler could not read it: ${result.errors[0].split('\n')[0]}`);
    const findings = audit(result, files, deployedOptions(d)).map((f) => {
      const lines = d.sources[f.file].split('\n');
      const from = Math.max(0, f.line - 5);
      return { ...f, around: lines.slice(from, from + 9).map((l, i): [number, string] => [from + 1 + i, l]) };
    });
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
    });
  } catch (e) {
    say({ id, step: 'failed', message: e instanceof Error ? e.message : String(e) });
  }
});
