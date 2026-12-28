// From what was typed on the command line (nothing, folders, files, patterns) to projects and files.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Config } from './config';
import { findConfig } from './config';
import { globToRegExp, isGlob, matches, posix, relativeTo, solidityFiles } from './files';
import { findProjects, findRoot, isDir, isFile, loadProject, nothingToCheck, ownSources, projectSources, type Project } from './project';

export interface Target {
  project: Project;
  config?: Config;
  /** Relative to the project's root. */
  files: string[];
  skipped: string[];
}

const strong = (dir: string) => findProjects(dir, 0).length > 0;

/** Remappings written for `base`, as they read from `root`. */
const rebase = (remappings: string[], base: string, root: string) =>
  remappings.map((r) => {
    const at = r.indexOf('=') + 1;
    if (!at) throw new Error(`"${r}" is not a remapping. Write prefix=path, for example @openzeppelin/=lib/openzeppelin-contracts/`);
    const target = relativeTo(root, resolve(base, r.slice(at)));
    return `${r.slice(0, at)}${target === '.' ? '' : target}${/[\\/]$/.test(r) && target !== '.' ? '/' : ''}`;
  });

export function expandGlob(pattern: string, cwd: string): string[] {
  const parts = posix(pattern).split('/');
  const fixed = parts.slice(0, parts.findIndex(isGlob)).join('/');
  const base = resolve(cwd, fixed || (pattern.startsWith('/') ? '/' : '.'));
  const rest = globToRegExp(parts.slice(parts.findIndex(isGlob)).join('/'));
  return solidityFiles(base, (p) => !/(^|\/)(node_modules|\.[^/]*)$/.test(p))
    .filter((p) => rest.test(p))
    .map((p) => join(base, p));
}

/** A project with the team's own settings applied. */
export function openProject(root: string): { project: Project; config?: Config } {
  const project = loadProject(root);
  const config = findConfig(root);
  if (config) {
    project.remappings.push(...rebase(config.remappings, config.dir, root));
    project.libs.push(...config.libs.map((l) => relativeTo(root, resolve(config.dir, l))));
  }
  return { project, config };
}

export function findTargets(paths: string[], cwd: string, remappings: string[] = []): Target[] {
  const byRoot = new Map<string, Target>();
  const target = (root: string): Target => {
    let t = byRoot.get(root);
    if (!t) {
      t = { ...openProject(root), files: [], skipped: [] };
      t.project.remappings.push(...rebase(remappings, cwd, root));
      byRoot.set(root, t);
    }
    return t;
  };
  const rootOf = (dir: string) => findRoot(dir) ?? cwd;
  const kept = (t: Target, file: string) => !t.config || !matches(t.config.exclude, relativeTo(t.config.dir, resolve(t.project.root, file)));
  const add = (t: Target, found: { files: string[]; skipped: string[] }) => {
    t.files.push(...found.files.filter((f) => kept(t, f)));
    t.skipped.push(...found.skipped);
  };
  const whole = (root: string) => {
    const t = target(root);
    if (!t.config?.files) return add(t, projectSources(t.project));
    for (const f of t.config.files) one(f, t.config.dir, t);
  };
  const one = (path: string, from: string, into?: Target) => {
    const full = resolve(from, path);
    if (isDir(full)) {
      if (!into && strong(full)) return whole(full);
      const t = into ?? target(rootOf(full));
      return add(t, ownSources(t.project, full));
    }
    if (isFile(full)) {
      if (!full.endsWith('.sol')) throw new Error(`${path} is not a Solidity file.${/\.vy$/.test(full) ? ' vaultlint does not read Vyper.' : ''}`);
      const t = into ?? target(rootOf(dirname(full)));
      t.files.push(relativeTo(t.project.root, full));
      return;
    }
    if (!isGlob(path)) throw new Error(`There is no ${path}${existsSync(from) ? ` in ${posix(from)}` : ''}.`);
    const found = expandGlob(path, from);
    if (!found.length) throw new Error(`No Solidity file matches ${path}.`);
    for (const f of found) {
      const t = into ?? target(rootOf(dirname(f)));
      const name = relativeTo(t.project.root, f);
      if (kept(t, name)) t.files.push(name);
    }
  };

  if (paths.length) for (const p of paths) one(p, cwd);
  else {
    const root = findRoot(cwd);
    const several = root && strong(root) ? [root] : findProjects(cwd);
    for (const r of several.length ? several : [root ?? cwd]) whole(r);
  }
  const all = [...byRoot.values()];
  for (const t of all) {
    t.files = [...new Set(t.files)].sort();
    t.skipped = [...new Set(t.skipped)].filter((f) => !t.files.includes(f));
  }
  const full = all.filter((t) => t.files.length);
  if (!full.length) throw new Error(nothingToCheck(all[0].project));
  return full;
}
