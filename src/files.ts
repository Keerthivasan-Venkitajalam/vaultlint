// Paths, globs and walking a source folder. Paths are written with "/" everywhere, also on Windows.
import { type Dirent, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

export const posix = (p: string) => (sep === '\\' ? p.replaceAll('\\', '/') : p);

/** `path` as seen from `from`, or absolute when it is on another drive. */
export function relativeTo(from: string, path: string): string {
  const r = relative(from, path);
  return posix(r === '' ? '.' : r);
}

/** True when `path` is `dir` or inside it. */
export function inside(dir: string, path: string): boolean {
  const r = relative(dir, path);
  return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`));
}

export const isGlob = (p: string) => /[*?{]/.test(p);

/** `**` crosses folders, `*` and `?` stay inside a name, `{a,b}` is either. A pattern that names a folder covers all of it. */
export function globToRegExp(glob: string): RegExp {
  const g = posix(glob).replace(/^\.\//, '').replace(/\/$/, '');
  let out = '';
  let depth = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (g.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 2;
    } else if (g.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') {
      out += '(?:';
      depth++;
    } else if (c === '}' && depth) {
      out += ')';
      depth--;
    } else if (c === ',' && depth) out += '|';
    else out += c.replace(/[\\^$.|+()[\]{}]/g, '\\$&');
  }
  return new RegExp(`^${out}${')'.repeat(depth)}(?:/.*)?$`);
}

export const matches = (patterns: string[], path: string) => patterns.some((p) => globToRegExp(p).test(path));

/** Every .sol file under `dir`, as paths relative to it. `enter` decides about each folder. */
export function solidityFiles(dir: string, enter: (path: string) => boolean): string[] {
  const out: string[] = [];
  const visit = (at: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(dir, at), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (enter(path)) visit(path);
      } else if (e.name.endsWith('.sol')) out.push(path);
    }
  };
  visit('');
  return out.sort();
}
