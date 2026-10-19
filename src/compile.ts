import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';

const require = createRequire(import.meta.url);
const solc = require('solc');

export interface CompiledSource {
  path: string;
  content: string;
  ast: any;
  lineStarts: number[];
}

export interface CompileResult {
  sources: Record<string, CompiledSource>;
  errors: string[];
  warnings: string[];
  compiler: string;
}

export interface CompileOptions {
  /** Directories searched for imports such as "@openzeppelin/…" (e.g. node_modules, lib). */
  includePaths?: string[];
  /** Prefix remappings, e.g. { "forge-std/": "node_modules/forge-std/src/" }. */
  remappings?: Record<string, string>;
}

/**
 * Compiles Solidity with solc-js up to semantic analysis (no code generation)
 * and returns the typed AST of every source, including imported libraries.
 */
export function compile(files: string[], { includePaths = ['node_modules'], remappings = {} }: CompileOptions = {}): CompileResult {
  const root = process.cwd();
  const toKey = (p: string) => relative(root, resolve(p)).split(sep).join('/');
  const sources: Record<string, { content: string }> = {};
  for (const f of files) sources[toKey(f)] = { content: readFileSync(f, 'utf8') };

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

  const input = {
    language: 'Solidity',
    sources,
    settings: { outputSelection: { '*': { '': ['ast'] } } },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const e of output.errors ?? []) (e.severity === 'error' ? errors : warnings).push(e.formattedMessage ?? e.message);

  const compiled: Record<string, CompiledSource> = {};
  for (const [path, out] of Object.entries<any>(output.sources ?? {})) {
    const content = sources[path]?.content ?? (findImports(path) as { contents?: string }).contents ?? '';
    const lineStarts = [0];
    for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) lineStarts.push(i + 1);
    compiled[path] = { path, content, ast: out.ast, lineStarts };
  }
  return { sources: compiled, errors, warnings, compiler: solc.version() };
}

/** 1-based line of a solc "offset:length:fileIndex" source location. */
export function lineOf(src: CompiledSource, location: string): number {
  const offset = Number(location.split(':')[0]);
  let lo = 0;
  let hi = src.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (src.lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export const projectRoot = () => dirname(resolve('package.json'));
