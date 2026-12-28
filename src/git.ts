import { execFileSync } from 'node:child_process';

const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** Files under `root`, relative to it, that differ from `ref`: committed since the branches parted, uncommitted, or new. */
export function changedFiles(root: string, ref: string): string[] {
  try {
    git(root, 'rev-parse', '--git-dir');
  } catch (e) {
    throw new Error(
      (e as { code?: string }).code === 'ENOENT'
        ? 'git is not installed, so there is no telling what changed.'
        : `${root} is not in a git repository, so there is no telling what changed.`,
    );
  }
  let base: string;
  try {
    base = git(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`).trim();
  } catch {
    // A repository without commits: everything is new.
    if (ref === 'HEAD') return git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);
    throw new Error(`git does not know "${ref}". Fetch it first, for example: git fetch --depth=1 origin ${ref.replace(/^origin\//, '')}`);
  }
  try {
    base = git(root, 'merge-base', base, 'HEAD').trim();
  } catch {
    // A shallow clone does not know where the branches parted. The commit itself is then the closest thing.
  }
  const changed = git(root, 'diff', '--name-only', '-z', '--relative', '--no-renames', '--diff-filter=d', '--ignore-submodules=dirty', base, '--');
  const fresh = git(root, 'ls-files', '-z', '--others', '--exclude-standard');
  return [...new Set(`${changed}\0${fresh}`.split('\0').filter(Boolean))];
}
