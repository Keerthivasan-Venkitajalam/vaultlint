// What is being checked: where a project keeps its contracts, its libraries and its import settings.
// Read from foundry.toml, remappings.txt and hardhat.config.*, as text: nothing in the project is run.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { posix, relativeTo, solidityFiles } from './files';
import { parseToml, type Toml } from './toml';

export interface Project {
  root: string;
  kind: 'foundry' | 'hardhat' | 'plain';
  /** Folders with the project's own contracts, relative to the root. */
  sources: string[];
  /** Folders where libraries are looked up, relative to the root. */
  libs: string[];
  remappings: string[];
  /** Compiler versions the project names. */
  solc: string[];
  /** Folders and files that hold no contracts to deploy. */
  skip: string[];
}

const HARDHAT = ['hardhat.config.ts', 'hardhat.config.js', 'hardhat.config.cjs', 'hardhat.config.mjs', 'hardhat.config.mts', 'hardhat.config.cts'];
const STRONG = ['foundry.toml', ...HARDHAT];
const WEAK = ['vaultlint.json', 'remappings.txt', 'package.json', '.git'];

/** Folders that are never a project's own contracts, wherever they are. */
const NOT_OWN = /^(node_modules|\..*|tests?|scripts?|mocks?|out|artifacts|cache|cache_forge|broadcast|typechain(-types)?|coverage)$/i;
const NOT_OWN_FILE = /\.(t|s)\.sol$/;

export const isFile = (p: string) => !!statSync(p, { throwIfNoEntry: false })?.isFile();
export const isDir = (p: string) => !!statSync(p, { throwIfNoEntry: false })?.isDirectory();

/** The project folder that `from` is in: the nearest one with a Foundry or Hardhat configuration, or else with any sign of a project. */
export function findRoot(from: string): string | undefined {
  const up: string[] = [];
  for (let at = resolve(from); ; at = dirname(at)) {
    up.push(at);
    if (dirname(at) === at) break;
  }
  return up.find((d) => STRONG.some((f) => isFile(join(d, f)))) ?? up.find((d) => WEAK.some((f) => existsSync(join(d, f))));
}

/** Foundry and Hardhat projects at or below `dir`, for repositories that hold several. */
export function findProjects(dir: string, depth = 3): string[] {
  if (STRONG.some((f) => isFile(join(dir, f)))) return [resolve(dir)];
  if (!depth) return [];
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !NOT_OWN.test(e.name) && e.name !== 'lib')
      .map((e) => e.name);
  } catch {
    return [];
  }
  return names.sort().flatMap((n) => findProjects(join(dir, n), depth - 1));
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const remappingLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.includes('=') && !l.startsWith('#'));

/** Remappings a folder declares for itself, in foundry.toml and remappings.txt. */
export function ownRemappings(dir: string): string[] {
  const txt = join(dir, 'remappings.txt');
  const own = isFile(txt) ? remappingLines(readFileSync(txt, 'utf8')) : [];
  const toml = join(dir, 'foundry.toml');
  if (!isFile(toml)) return own;
  try {
    return [...own, ...strings(profile(readFileSync(toml, 'utf8')).remappings)];
  } catch {
    return own;
  }
}

function profile(text: string): Toml {
  const profiles = (parseToml(text).profile ?? {}) as Record<string, Toml>;
  return { ...profiles.default, ...profiles[process.env.FOUNDRY_PROFILE ?? 'default'] };
}

function foundry(root: string): Omit<Project, 'root' | 'kind'> {
  let p: Toml;
  try {
    p = profile(readFileSync(join(root, 'foundry.toml'), 'utf8'));
  } catch (e) {
    throw new Error(`foundry.toml could not be read (${(e as Error).message}).`);
  }
  const text = (key: string, fallback: string) => (typeof p[key] === 'string' ? (p[key] as string).replace(/\/+$/, '') : fallback);
  const libs = p.libs === undefined ? ['lib', ...(isDir(join(root, 'node_modules')) ? ['node_modules'] : [])] : strings(p.libs);
  const src = text('src', isDir(join(root, 'src')) || !isDir(join(root, 'contracts')) ? 'src' : 'contracts');
  const version = [p.solc, p.solc_version].find((v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v));
  return {
    sources: [src],
    libs,
    remappings: ownRemappings(root),
    solc: version ? [version as string] : [],
    skip: [text('test', 'test'), text('script', 'script'), text('out', 'out'), text('cache_path', 'cache')],
  };
}

function hardhat(root: string, file: string): Omit<Project, 'root' | 'kind'> {
  const text = readFileSync(join(root, file), 'utf8').replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s ?? '');
  const paths = /\bpaths\s*:\s*\{([^}]*)\}/.exec(text)?.[1] ?? '';
  const sources = [...(/\bsources\s*:\s*(\[[^\]]*\]|"[^"]*"|'[^']*'|`[^`]*`)/.exec(paths)?.[1] ?? '').matchAll(/["'`]([^"'`$]+)["'`]/g)].map((m) =>
    m[1].replace(/^\.\//, '').replace(/\/+$/, ''),
  );
  return {
    sources: sources.length ? sources : ['contracts'],
    libs: ['node_modules'],
    remappings: ownRemappings(root),
    solc: [...new Set([...text.matchAll(/(?:\bversion|\bsolidity)\s*:\s*["'`](\d+\.\d+\.\d+)["'`]/g)].map((m) => m[1]))],
    skip: [],
  };
}

export function loadProject(root: string): Project {
  const config = HARDHAT.find((f) => isFile(join(root, f)));
  if (isFile(join(root, 'foundry.toml'))) {
    const f = foundry(root);
    // Projects that use both keep their libraries in both places.
    if (config) {
      if (!f.libs.includes('node_modules')) f.libs.push('node_modules');
      f.solc.push(...hardhat(root, config).solc.filter((v) => !f.solc.includes(v)));
    }
    return { root, kind: 'foundry', ...f };
  }
  if (config) return { root, kind: 'hardhat', ...hardhat(root, config) };
  const found = ['contracts', 'src'].filter((d) => isDir(join(root, d)) && solidityFiles(join(root, d), (p) => !NOT_OWN.test(p.split('/').at(-1)!)).length);
  return { root, kind: 'plain', sources: found.length ? found : ['.'], libs: ['node_modules', 'lib'], remappings: ownRemappings(root), solc: [], skip: [] };
}

export interface Sources {
  /** Relative to the project's root. */
  files: string[];
  /** Tests, scripts and mocks in the same folders that are left out. */
  skipped: string[];
}

/** The contracts in `dir` (absolute) that a project would deploy. */
export function ownSources(project: Project, dir: string): Sources {
  const files: string[] = [];
  const skipped: string[] = [];
  const at = relativeTo(project.root, dir);
  const key = (path: string) => (at === '.' ? path : `${at}/${path}`);
  const never = new Set([...project.libs, ...project.skip].filter((d) => d !== at && d !== '.'));
  const all = solidityFiles(dir, (path) => !never.has(key(path)) && !/(^|\/)(node_modules|\.[^/]*)$/.test(path));
  for (const path of all) {
    const own =
      !path
        .split('/')
        .slice(0, -1)
        .some((d) => NOT_OWN.test(d)) && !NOT_OWN_FILE.test(path);
    (own ? files : skipped).push(key(path));
  }
  return { files, skipped };
}

/** All of the project's own contracts. */
export function projectSources(project: Project): Sources {
  const found = project.sources.map((s) => ownSources(project, resolve(project.root, s)));
  return { files: [...new Set(found.flatMap((f) => f.files))], skipped: [...new Set(found.flatMap((f) => f.skipped))] };
}

/** Why nothing was found to check, and what to do about it. */
export function nothingToCheck(project: Project): string {
  const where = project.sources.map((s) => (s === '.' ? 'this folder' : `${s}/`)).join(' or ');
  const how =
    project.kind === 'plain'
      ? 'Name the files or the folder: vaultlint audit path/to/contracts'
      : `That is where the ${project.kind === 'foundry' ? 'foundry.toml' : 'Hardhat config'} says the contracts are.`;
  return `No Solidity files in ${where} (${posix(project.root)}). ${how}`;
}
