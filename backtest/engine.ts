// Gets the exact source of a contract that was hacked (or never was) and runs vaultlint on it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { bundled } from '../src/compile';
import { compileDeployed, fetchDeployed, deployedOptions, ownFiles, type Deployed } from '../src/deployed';
import { audit, type Finding } from '../src/detectors';
import { solcRelease } from '../src/solc-release';

export interface Case {
  id: string;
  name: string;
  /** Verified on Sourcify. */
  address?: string;
  chain?: number;
  /** The proxy in front of it, when `address` is an implementation that has been replaced since. */
  at?: string;
  /** The last block before the attack; for a live vault, the block it was read at. */
  block?: number;
  /** Or a public repository, at the last commit before the attack. */
  repo?: string;
  commit?: string;
  file?: string;
  contract?: string;
  compiler?: string;
  packages?: Record<string, string>;
}

export interface Outcome {
  id: string;
  compiler: string;
  contract: string;
  files: number;
  lines: number;
  ms: number;
  errors: string[];
  findings: Array<Finding & { code: string }>;
}

export const CACHE = 'build/backtest';

/** A file and everything it imports, from GitHub at a commit; packages from unpkg at a version. */
async function fromRepo(c: Case): Promise<Deployed> {
  const sources: Record<string, string> = {};
  const open = [c.file!];
  while (open.length) {
    const batch = open.splice(0).filter((path) => sources[path] === undefined);
    await Promise.all(
      [...new Set(batch)].map(async (path) => {
        const pkg = /^(@[^/]+\/[^/]+|[a-z][\w-]*)\/(.*)$/.exec(path);
        const version = pkg && c.packages?.[pkg[1]];
        const url = version ? `https://unpkg.com/${pkg[1]}@${version}/${pkg[2]}` : `https://raw.githubusercontent.com/${c.repo}/${c.commit}/${path}`;
        const r = await fetch(url);
        if (!r.ok) throw new Error(`${r.status} for ${url}`);
        sources[path] = await r.text();
        for (const [, to] of sources[path].matchAll(/^\s*import\s[^;]*?["']([^"']+\.sol)["']/gm))
          open.push(to.startsWith('.') ? posix.join(posix.dirname(path), to) : to);
      }),
    );
  }
  return {
    address: `${c.repo}@${c.commit!.slice(0, 7)}`,
    chain: c.chain ?? 1,
    name: `${c.file}:${c.contract}`,
    compiler: c.compiler!,
    sources,
    remappings: [],
  };
}

export async function source(c: Case): Promise<Deployed> {
  mkdirSync(CACHE, { recursive: true });
  const file = `${CACHE}/${c.id}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  let d: Deployed;
  for (let attempt = 0; ; attempt++) {
    try {
      d = c.address ? await fetchDeployed(c.address, c.chain) : await fromRepo(c);
      break;
    } catch (e) {
      if (attempt > 5 || /no verified source|is written in|does not accept/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
    }
  }
  writeFileSync(file, JSON.stringify(d));
  return d;
}

export async function check(c: Case): Promise<Outcome> {
  const d = await source(c);
  const solc = /^0\.[89]\./.test(d.compiler) ? bundled : await solcRelease(d.compiler);
  const own = ownFiles(d);
  const started = performance.now();
  const result = compileDeployed(solc, d);
  const findings = result.errors.length ? [] : audit(result, own, deployedOptions(d));
  return {
    id: c.id,
    compiler: d.compiler.split('+')[0],
    contract: d.name.slice(d.name.lastIndexOf(':') + 1),
    files: own.length,
    lines: own.reduce((n, f) => n + d.sources[f].split('\n').length, 0),
    ms: Math.round(performance.now() - started),
    errors: result.errors,
    findings: findings.map((f) => ({ ...f, code: d.sources[f.file].split('\n')[f.line - 1].trim() })),
  };
}
