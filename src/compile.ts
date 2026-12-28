import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';
import { compileSources, type CompileResult, type Solc } from './compile-core';

export { lineOf, type CompiledSource, type CompileResult } from './compile-core';

const require = createRequire(import.meta.url);
let loaded: Solc | undefined;
// Half a second and 100 MB, so only once something has to be compiled.
const solc = (): Solc => {
  loaded ??= require('solc') as Solc;
  return loaded;
};

/** The compiler that comes with vaultlint. */
export const bundled: Solc = { compile: (input, callbacks) => solc().compile(input, callbacks), version: () => solc().version() };

/** Its version number ("0.8.37"), known without loading it. */
export const bundledVersion: string = require('solc/package.json').version;

export interface CompileOptions {
  /** Directories searched for imports such as "@openzeppelin/…" (e.g. node_modules, lib). */
  includePaths?: string[];
  /** Prefix remappings, e.g. { "forge-std/": "node_modules/forge-std/src/" }. */
  remappings?: Record<string, string>;
}

/** Compiles files from disk, finding imports in `includePaths` (see compile-core.ts). The command line uses check.ts, which knows about projects. */
export function compile(files: string[], { includePaths = ['node_modules'], remappings = {} }: CompileOptions = {}): CompileResult {
  const root = process.cwd();
  const toKey = (p: string) => relative(root, resolve(p)).split(sep).join('/');
  const sources = Object.fromEntries(files.map((f) => [toKey(f), readFileSync(f, 'utf8')]));

  const findImports = (path: string) => {
    let candidate = path;
    for (const [prefix, target] of Object.entries(remappings)) {
      if (path.startsWith(prefix)) candidate = target + path.slice(prefix.length);
    }
    const tries = [candidate, ...includePaths.map((dir) => join(dir, candidate))];
    for (const t of tries) {
      if (existsSync(t)) return { contents: readFileSync(t, 'utf8') };
    }
    return { error: `File not found: ${path} (searched ${tries.join(', ')})` };
  };

  return compileSources(bundled, sources, findImports);
}
