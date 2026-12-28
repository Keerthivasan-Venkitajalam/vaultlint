// Which file imports which, found by reading the import lines, before any compiler runs.
// It tells what a change can affect, which files have to be compiled together, and what is missing.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inside, relativeTo } from './files';
import { isDir, isFile, ownRemappings, type Project } from './project';

export interface Scan {
  imports: Array<{ path: string; line: number }>;
  pragmas: string[];
  /** Has code of its own: a contract, a library or a free function, not only interfaces and types. */
  code: boolean;
  /** Speaks of shares, vaults or ciphertexts at all. */
  vault: boolean;
}

const VAULT =
  /\b(ERC4626\w*|IERC4626|ERC7540\w*|IERC7540\w*|I?ERC7984\w*|totalAssets|convertTo(Assets|Shares)|preview(Deposit|Mint|Withdraw|Redeem)|request(Deposit|Redeem)|pricePerShare|getPricePerFullShare|exchangeRate\w*|FHE|TFHE|euint\d+)\b/;

/** Comments become blanks of the same length, so positions stay true. */
const withoutComments = (source: string) =>
  source.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (whole, string) => string ?? whole.replace(/[^\n]/g, ' '));

export function scan(source: string): Scan {
  const text = withoutComments(source);
  const imports: Scan['imports'] = [];
  // Strings are matched first, so that the word "import" inside one is not taken for a statement.
  for (const m of text.matchAll(
    /\bimport\b\s*(?:(?:\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+(?:\s+as\s+[\w$]+)?)\s*from\s*)?(["'])(.*?)\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
  ))
    if (m[2] !== undefined) imports.push({ path: m[2], line: text.slice(0, m.index).split('\n').length });
  const bare = text.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
  return {
    imports,
    pragmas: [...text.matchAll(/\bpragma\s+solidity\s+([^;]+);/g)].map((m) => m[1].replace(/["']/g, '').trim()),
    code: /\b(contract|library)\s+[\w$]+[^;{]*\{|\bfunction\s+[\w$]+\s*\([^;{]*\{/.test(bare),
    vault: VAULT.test(bare),
  };
}

interface Remapping {
  context: string;
  prefix: string;
  target: string;
}

const parseRemapping = (line: string, context = ''): Remapping | undefined => {
  const m = /^(?:([^:=]*):)?([^=]+)=(.*)$/.exec(line.trim());
  return m ? { context: m[1] ?? context, prefix: m[2], target: m[3] } : undefined;
};

/** solc's own rule: the longest matching context wins, then the longest prefix, then the last one written. */
function remap(remappings: Remapping[], path: string, from: string): string | undefined {
  let best: Remapping | undefined;
  for (const r of remappings) {
    if (!from.startsWith(r.context) || !path.startsWith(r.prefix)) continue;
    if (best && (r.context.length < best.context.length || (r.context.length === best.context.length && r.prefix.length < best.prefix.length))) continue;
    best = r;
  }
  return best && best.target + path.slice(best.prefix.length);
}

/** The name solc gives a relative import. */
function relativeName(path: string, from: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const p of path.split('/')) {
    if (p === '..') parts.pop();
    else if (p !== '.' && p !== '') parts.push(p);
  }
  return parts.join('/');
}

export interface Unit {
  /** The name it is compiled under. */
  name: string;
  file: string;
  content: string;
  hash: string;
  scan: Scan;
  /** Units it imports, by the path written in the source. */
  imports: Map<string, string>;
}

export interface Missing {
  file: string;
  line: number;
  path: string;
}

interface Found {
  name: string;
  file: string;
}

const isRelative = (path: string) => path.startsWith('./') || path.startsWith('../');

function first<T, R>(list: T[], find: (item: T) => R | undefined): R | undefined {
  for (const item of list) {
    const hit = find(item);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Finds and reads files for one project, once each. */
export class Files {
  readonly units = new Map<string, Unit>();
  readonly missing: Missing[] = [];
  private readonly remappings: Remapping[];
  private readonly nested = new Map<string, Remapping[]>();
  private readonly found = new Map<string, Found | undefined>();
  /** Folders to look in: those asked for, the project's own, and node_modules in the folders above (workspaces hoist them there). */
  private readonly libraries: string[];

  constructor(
    readonly project: Project,
    /** Extra folders to look for libraries in (absolute). */
    include: string[] = [],
    /** Text that replaces what is on disk, by absolute path: files open in an editor. */
    private readonly overlay: Map<string, string> = new Map(),
  ) {
    this.remappings = project.remappings.map((r) => parseRemapping(r)).filter((r) => !!r);
    const above: string[] = [];
    for (let d = dirname(project.root); ; d = dirname(d)) {
      above.push(join(d, 'node_modules'));
      if (dirname(d) === d) break;
    }
    this.libraries = [...include, ...project.libs.map((l) => resolve(project.root, l)), ...above.filter((d) => isDir(d))];
  }

  /** The import closure of `names`, itself included. Reads what it has not read yet. */
  closure(names: string[]): Set<string> {
    const seen = new Set<string>();
    const todo = [...names];
    for (let name = todo.pop(); name !== undefined; name = todo.pop()) {
      if (seen.has(name)) continue;
      const unit = this.unit(name);
      if (!unit) continue;
      seen.add(name);
      todo.push(...unit.imports.values());
    }
    return seen;
  }

  unit(name: string, file = resolve(this.project.root, name)): Unit | undefined {
    const known = this.units.get(name);
    if (known) return known;
    const content = this.overlay.get(file) ?? (existsSync(file) ? readFileSync(file, 'utf8') : undefined);
    if (content === undefined) return undefined;
    const unit: Unit = {
      name,
      file,
      content,
      hash: createHash('sha256').update(content).digest('base64url').slice(0, 22),
      scan: scan(content),
      imports: new Map(),
    };
    this.units.set(name, unit);
    for (const i of unit.scan.imports) {
      const to = this.resolve(i.path, name);
      if (!to) this.missing.push({ file: name, line: i.line, path: i.path });
      else if (this.unit(to.name, to.file)) unit.imports.set(i.path, to.name);
    }
    return unit;
  }

  /** The file an import means, and the name it should have so that one file never has two names. */
  resolve(path: string, from: string): Found | undefined {
    if (isRelative(path)) {
      const name = relativeName(path, from);
      const mapped = remap(this.remappings, name, from);
      return (
        (mapped === undefined ? undefined : this.at(resolve(this.project.root, mapped), mapped)) ??
        this.at(resolve(dirname(this.units.get(from)!.file), path), name)
      );
    }
    const lib = this.libraryOf(from);
    const context = this.remappings.reduce((longest, r) => (r.context.length > longest.length && from.startsWith(r.context) ? r.context : longest), '');
    const key = `${lib}|${context}|${path}`;
    if (!this.found.has(key)) this.found.set(key, this.look(path, from, lib));
    return this.found.get(key);
  }

  /** Where the file behind an import should have been, as far as the settings say. */
  meant(path: string, from: string): string {
    const name = isRelative(path) ? relativeName(path, from) : path;
    return remap(this.remappings, name, from) ?? name;
  }

  private at(file: string, name: string): Found | undefined {
    if (!this.overlay.has(file) && !isFile(file)) return undefined;
    return { file, name: inside(this.project.root, file) ? relativeTo(this.project.root, file) : name };
  }

  private look(name: string, from: string, lib: string): Found | undefined {
    const { root } = this.project;
    const mapped = remap(this.remappings, name, from);
    if (mapped !== undefined) {
      const hit = this.at(resolve(root, mapped), mapped) ?? first(this.libraries, (dir) => this.at(join(dir, mapped), mapped));
      if (hit) return hit;
    }
    const direct = () => this.at(resolve(root, name), name);
    const hit = (lib ? undefined : direct()) ?? this.inLibraries(name, this.libraries);
    if (hit) return hit;
    // A library's own settings, and the dependencies it brought along. The project's copy comes first, as with forge.
    for (let inner = lib; inner; inner = this.libraryOf(inner.slice(0, -1))) {
      const own = remap(this.nestedRemappings(inner), name, from);
      const nested =
        (own === undefined ? undefined : this.at(resolve(root, own), own)) ??
        this.at(resolve(root, inner, name), name) ??
        this.inLibraries(name, [join(root, inner, 'lib'), join(root, inner, 'node_modules')]);
      if (nested) return nested;
    }
    return lib ? direct() : undefined;
  }

  private inLibraries(name: string, dirs: string[]): Found | undefined {
    const cut = name.indexOf('/', name.startsWith('@') ? name.indexOf('/') + 1 : 0);
    if (cut < 0) return first(dirs, (dir) => this.at(join(dir, name), name));
    // Foundry's convention: "solmate/tokens/…" is lib/solmate/src/tokens/….
    return first(dirs, (dir) => first(['', 'src/', 'contracts/'], (layout) => this.at(join(dir, name.slice(0, cut), layout, name.slice(cut + 1)), name)));
  }

  /** "lib/solmate/" for a file inside the library solmate, "" for the project's own files. */
  private libraryOf(name: string): string {
    const m = /^(.*(?:^|\/)(?:lib|node_modules|dependencies)\/(?:@[^/]+\/)?[^/]+\/)/.exec(name);
    return m && this.project.libs.some((l) => m[1].startsWith(`${l}/`)) ? m[1] : '';
  }

  private nestedRemappings(lib: string): Remapping[] {
    let list = this.nested.get(lib);
    if (!list) {
      list = ownRemappings(join(this.project.root, lib))
        .map((r) => parseRemapping(r))
        .filter((r) => !!r)
        .map((r) => ({ context: '', prefix: r.prefix, target: `${lib}${r.target.replace(/^\.\//, '')}` }));
      this.nested.set(lib, list);
    }
    return list;
  }

  /** Remappings that lead solc to exactly the files found here, for the imports of `names`. */
  remappingsFor(names: Iterable<string>): string[] {
    const targets = new Map<string, Map<string, string[]>>();
    for (const from of names) {
      for (const [path, to] of this.units.get(from)?.imports ?? []) {
        const name = isRelative(path) ? relativeName(path, from) : path;
        const by = targets.get(name) ?? new Map<string, string[]>();
        targets.set(name, by);
        by.set(to, [...(by.get(to) ?? []), from]);
      }
    }
    const out: string[] = [];
    for (const [name, by] of targets) {
      const [most, ...others] = [...by].sort((a, b) => b[1].length - a[1].length);
      if (most[0] !== name) out.push(`${name}=${most[0]}`);
      // The same words, another file: libraries that bring their own copy of a dependency.
      for (const [to, from] of others) for (const f of from) out.push(`${f}:${name}=${to}`);
    }
    return out.sort();
  }

  /** Files that must be compiled and judged together: those with code that import each other, in one step or several. */
  groups(names: string[]): string[][] {
    const parent = new Map(names.map((n) => [n, n]));
    const top = (n: string): string => {
      const p = parent.get(n)!;
      return p === n ? n : top(p);
    };
    const code = names.filter((n) => this.unit(n)?.scan.code);
    for (const n of code) for (const m of this.closure([n])) if (m !== n && parent.has(m) && this.units.get(m)!.scan.code) parent.set(top(m), top(n));
    const by = new Map<string, string[]>();
    for (const n of code) by.set(top(n), [...(by.get(top(n)) ?? []), n]);
    return [...by.values()];
  }
}

/** What usually fixes a missing import, judged by where it should be (`meant`) and what the project looks like. */
export function missingHint(project: Project, meant: string, path: string, from = ''): string {
  const { root } = project;
  const has = (f: string) => existsSync(join(root, f));
  const parts = path.split('/');
  const name = path.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const submodules = has('.gitmodules') ? [...readFileSync(join(root, '.gitmodules'), 'utf8').matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]) : [];
  const empty = submodules.filter((s) => !has(s) || !readdirSync(join(root, s)).length);
  if (empty.some((s) => meant.startsWith(`${s}/`) || s.endsWith(`/${name}`)))
    return 'Its submodule is not checked out. Run: git submodule update --init --recursive';
  if (has('package.json') && !has(`node_modules/${name}`)) {
    // A package that another package needs is npm's business as well.
    let listed = from.startsWith('node_modules/') && !isRelative(path);
    try {
      const p = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      listed ||= [p.dependencies, p.devDependencies, p.peerDependencies].some((d) => d?.[name]);
    } catch {}
    const run = has('pnpm-lock.yaml')
      ? 'pnpm install'
      : has('yarn.lock')
        ? 'yarn install'
        : has('bun.lock') || has('bun.lockb')
          ? 'bun install'
          : 'npm install';
    if (listed) return `It should be in node_modules, and is not. Run: ${run}`;
  }
  if (isRelative(path)) return 'Check the path. Upper and lower case matter on Linux.';
  if (empty.length) return 'Some submodules are not checked out. Run: git submodule update --init --recursive';
  if (project.kind === 'foundry' && !project.libs.some((l) => has(l))) return 'The libraries are not installed. Run: forge install';
  return `Say where it is, with --remap ${name}/=path/to/it/ or a line in remappings.txt.`;
}
