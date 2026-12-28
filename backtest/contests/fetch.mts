// Gets the code of a contest at the commit that was audited: the files in scope and everything they import, and
// nothing else. No third-party code is kept in this repository; it goes to build/contests/code.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import type { Deployed } from '../../src/deployed';

export interface Contest {
  id: string;
  /** Where the audited code is, and at which commit. */
  repo: string;
  commit: string;
  /** The folder of the project in that repository. */
  root?: string;
  report: string;
  compiler: string;
  remappings: string[];
  /** npm packages at the version the project locks. */
  packages?: Record<string, string>;
  /** In scope, from `root`. */
  scope: string[];
}

const CACHE = 'build/contests';
const text = async (url: string): Promise<string | undefined> => {
  const file = `${CACHE}/files/${url.replace(/^https:\/\//, '').replace(/[^\w.@-]+/g, '_')}`;
  if (existsSync(file)) return readFileSync(file, 'utf8');
  for (let i = 0; ; i++) {
    const r = await fetch(url).catch(() => undefined);
    if (r?.status === 404) return undefined;
    if (r?.ok) {
      const s = await r.text();
      mkdirSync(`${CACHE}/files`, { recursive: true });
      writeFileSync(file, s);
      return s;
    }
    if (i > 5) throw new Error(`${r?.status} for ${url}`);
    await new Promise((done) => setTimeout(done, 2000 * (i + 1)));
  }
};

/** The submodules of a repository at a commit: path, repository, commit. Reads the tree, not the files. */
const linksOf = new Map<string, Promise<Array<{ path: string; repo: string; commit: string }>>>();
const links = (repo: string, commit: string) => {
  const key = `${repo}@${commit}`;
  if (!linksOf.has(key))
    linksOf.set(
      key,
      (async () => {
        const file = `${CACHE}/links/${key.replace(/\W+/g, '_')}.json`;
        if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
        const modules = await text(`https://raw.githubusercontent.com/${repo}/${commit}/.gitmodules`);
        if (!modules?.includes('[')) return [];
        const dir = `${CACHE}/git/${repo.replace(/\W+/g, '_')}`;
        mkdirSync(dir, { recursive: true });
        const git = (...a: string[]) => {
          const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
          if (r.status) throw new Error(`git ${a[0]}: ${r.stderr}`);
          return r.stdout;
        };
        if (!existsSync(`${dir}/.git`)) git('init', '-q');
        git('fetch', '-q', '--depth', '1', '--filter=blob:none', `https://github.com/${repo}`, commit);
        const at = new Map([...git('ls-tree', '-r', commit).matchAll(/^160000 commit ([0-9a-f]{40})\t(.+)$/gm)].map((m) => [m[2], m[1]]));
        const urls = new Map(
          [...modules.matchAll(/path = (\S+)\s+url = (?:https:\/\/github\.com\/|git@github\.com:)(\S+)/g)].map((m) => [m[1], m[2].replace(/(\.git)?\/?$/, '')]),
        );
        const out = [...at].filter(([path]) => urls.has(path)).map(([path, c]) => ({ path, repo: urls.get(path)!, commit: c }));
        mkdirSync(`${CACHE}/links`, { recursive: true });
        writeFileSync(file, JSON.stringify(out));
        return out;
      })(),
    );
  return linksOf.get(key)!;
};

async function fromRepo(repo: string, commit: string, path: string): Promise<string | undefined> {
  const link = (await links(repo, commit)).find((l) => path.startsWith(`${l.path}/`));
  if (link) return fromRepo(link.repo, link.commit, path.slice(link.path.length + 1));
  return text(`https://raw.githubusercontent.com/${repo}/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`);
}

/** Where an import leads, the way solc works it out. */
function resolveImport(from: string, to: string, remappings: string[]): string {
  if (to.startsWith('.')) return posix.join(posix.dirname(from), to);
  let best: { context: string; prefix: string; target: string } | undefined;
  for (const r of remappings) {
    const [, context = '', prefix, target] = /^(?:([^:=]*):)?([^=]+)=(.*)$/.exec(r)!;
    if (!from.startsWith(context) || !to.startsWith(prefix)) continue;
    if (!best || context.length > best.context.length || (context.length === best.context.length && prefix.length >= best.prefix.length))
      best = { context, prefix, target };
  }
  return best ? best.target + to.slice(best.prefix.length) : to;
}

export async function code(c: Contest): Promise<Deployed> {
  const file = `${CACHE}/code/${c.id}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const sources: Record<string, string> = {};
  const missing: string[] = [];
  const read = async (path: string) => {
    const name = path.replace(/^node_modules\//, '');
    const pkg = Object.keys(c.packages ?? {}).find((p) => name.startsWith(`${p}/`));
    if (pkg) {
      const at = c.packages![pkg];
      return text(`https://unpkg.com/${at.includes('@') ? at : `${pkg}@${at}`}/${name.slice(pkg.length + 1)}`);
    }
    return fromRepo(c.repo, c.commit, posix.join(c.root ?? '', path));
  };
  let open = c.scope.map((path) => ({ path, from: 'scope' }));
  while (open.length) {
    const next: typeof open = [];
    const batch = [...new Map(open.filter((o) => sources[o.path] === undefined).map((o) => [o.path, o])).values()];
    for (let i = 0; i < batch.length; i += 8)
      await Promise.all(
        batch.slice(i, i + 8).map(async ({ path, from }) => {
          const s = await read(path);
          if (s === undefined) {
            missing.push(`${path} (from ${from})`);
            return;
          }
          sources[path] = s;
          for (const [, to] of s.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^\s*import\s[^;]*?["']([^"']+)["']/gm))
            next.push({ path: resolveImport(path, to, c.remappings), from: path });
        }),
      );
    open = next;
  }
  if (missing.length) throw new Error(`${c.id}: not found: ${missing.join('; ').slice(0, 1500)}`);
  const d: Deployed = {
    address: `${c.repo}@${c.commit.slice(0, 7)}`,
    chain: 0,
    name: `${c.scope[0]}:`,
    compiler: c.compiler,
    sources,
    remappings: c.remappings,
  };
  mkdirSync(`${CACHE}/code`, { recursive: true });
  writeFileSync(file, JSON.stringify(d));
  return d;
}
