// The exact compiler a contract was built with, for code the bundled one cannot read
// (Solidity before 0.8). Official builds only, checked against the published hash, kept on disk.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Solc } from './compile-core';
import { newest } from './semver';

const OFFICIAL = 'https://binaries.soliditylang.org/bin';

/** Where vaultlint keeps compilers and earlier results. */
export const cacheDir = () => join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'vaultlint');

interface List {
  builds: Array<{ path: string; longVersion: string; sha256: string }>;
  /** "0.8.26" to the name of its file. */
  releases?: Record<string, string>;
}

/** `fetch`, with a message that says what to do when there is no connection. */
export async function reach(url: string, what: string, get: typeof fetch = fetch): Promise<Response> {
  try {
    return await get(url);
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new Error(
      `${new URL(url).host} could not be reached${cause ? ` (${cause})` : ''}, and ${what}. Check the connection, or the proxy and firewall in CI.`,
    );
  }
}

async function download(path: string): Promise<Buffer> {
  const r = await reach(`${OFFICIAL}/${path}`, 'the Solidity compiler has to be downloaded once from there');
  if (!r.ok) throw new Error(`Could not download the Solidity compiler (${r.status} for ${path}).`);
  return Buffer.from(await r.arrayBuffer());
}

/** What is on disk, if it is there and whole. */
function kept<T>(file: string, read: (bytes: Buffer) => T): T | undefined {
  try {
    return read(readFileSync(file));
  } catch {
    return undefined;
  }
}

/** Keeps a file whole or not at all: two runs may write it at once, and either may be stopped halfway. */
function keep(file: string, bytes: Buffer): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, bytes);
    renameSync(part, file);
    return true;
  } catch {
    // A home folder that can't be written to, as in some containers, only costs another download next time.
    return false;
  }
}

/** The list of official builds, asked for again when the one on disk does not have what is `wanted`. */
async function find<T>(dir: string, wanted: (list: List) => T | undefined): Promise<T | undefined> {
  const file = join(dir, 'list.json');
  const known = kept(file, (bytes) => wanted(JSON.parse(bytes.toString('utf8'))));
  if (known) return known;
  const raw = await download('list.json');
  keep(file, raw);
  return wanted(JSON.parse(raw.toString('utf8')));
}

/** The release that fits every `pragma solidity` range: one of `preferred` if it does, or else the newest. */
export async function pickRelease(ranges: string[], preferred: string[] = [], dir = cacheDir()): Promise<string | undefined> {
  return find(dir, ({ builds, releases = {} }) => {
    const version =
      newest(
        preferred.filter((v) => releases[v]),
        ranges,
      ) ?? newest(Object.keys(releases), ranges);
    return version && builds.find((b) => b.path === releases[version])?.longVersion;
  });
}

/** `version` as Sourcify and explorers give it: "0.6.12+commit.27d51765". */
export async function solcRelease(version: string, dir = cacheDir()): Promise<Solc> {
  const require = createRequire(import.meta.url);
  const wrapper = require('solc/wrapper') as (m: unknown) => Solc;
  const build = await find(dir, (list) => list.builds.find((b) => b.longVersion === version));
  if (!build) throw new Error(`There is no official Solidity build called ${version}.`);
  const name = build.path.replace(/[^\w.+-]/g, '_').replace(/\.js$/, '.cjs');
  // Checked every time, also when it comes from disk: this file is about to be run.
  const genuine = (bytes: Buffer) => {
    if (`0x${createHash('sha256').update(bytes).digest('hex')}` !== build.sha256) throw new Error(`${build.path} does not match its published SHA-256 hash.`);
    return bytes;
  };
  let file = join(dir, name);
  if (!kept(file, genuine)) {
    const bytes = genuine(await download(build.path));
    if (!keep(file, bytes)) {
      file = join(mkdtempSync(join(tmpdir(), 'vaultlint-')), name);
      writeFileSync(file, bytes);
    }
  }
  return wrapper(require(resolve(file)));
}
