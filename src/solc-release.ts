// The exact compiler a deployed contract was built with, for code the bundled one cannot read
// (Solidity before 0.8). Official builds only, checked against the published hash, kept on disk.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Solc } from './compile-core';

const OFFICIAL = 'https://binaries.soliditylang.org/bin';

/** `version` as Sourcify and explorers give it: "0.6.12+commit.27d51765". */
export async function solcRelease(version: string, dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'vaultlint')): Promise<Solc> {
  const require = createRequire(import.meta.url);
  const wrapper = require('solc/wrapper') as (m: unknown) => Solc;
  const list = join(dir, 'list.json');
  const read = async (path: string) => {
    const r = await fetch(`${OFFICIAL}/${path}`);
    if (!r.ok) throw new Error(`Could not download the Solidity compiler (${r.status} for ${path}).`);
    return Buffer.from(await r.arrayBuffer());
  };
  mkdirSync(dir, { recursive: true });
  const wanted = (raw: string) =>
    (JSON.parse(raw).builds as Array<{ path: string; longVersion: string; sha256: string }>).find((b) => b.longVersion === version);
  let build = existsSync(list) ? wanted(readFileSync(list, 'utf8')) : undefined;
  if (!build) {
    const raw = await read('list.json');
    writeFileSync(list, raw);
    build = wanted(raw.toString('utf8'));
  }
  if (!build) throw new Error(`There is no official Solidity build called ${version}.`);
  const file = join(dir, build.path.replace(/[^\w.+-]/g, '_').replace(/\.js$/, '.cjs'));
  const bytes = existsSync(file) ? readFileSync(file) : await read(build.path);
  // Checked every time, also when it comes from disk: this file is about to be run.
  if (`0x${createHash('sha256').update(bytes).digest('hex')}` !== build.sha256) throw new Error(`${build.path} does not match its published SHA-256 hash.`);
  if (!existsSync(file)) writeFileSync(file, bytes);
  return wrapper(require(resolve(file)));
}
