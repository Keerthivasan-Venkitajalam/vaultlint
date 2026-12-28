// The GitHub Action's script, run the way a runner does: a shallow clone of a merge commit, and files for its outputs.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundle, cleanUp, project, token, vault, write } from './temp';

// On Windows plain "bash" may be the Linux subsystem, which sees other paths.
const BASH = process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe'].find((p) => existsSync(p)) : 'bash';
const posixPath = (p: string) => p.replaceAll('\\', '/');

afterAll(cleanUp);

describe.skipIf(!BASH)('the GitHub Action', () => {
  let cli = '';
  beforeAll(async () => {
    cli = await bundle('action');
  });

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();

  const act = (cwd: string, env: Record<string, string>) => {
    const out = project({ output: '', summary: '' });
    const r = spawnSync(BASH!, [posixPath(resolve('scripts/action.sh'))], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        // The runner's own values, when these tests run in a workflow.
        BASE: '',
        XDG_CACHE_HOME: out,
        VAULTLINT_CLI: posixPath(cli),
        GITHUB_OUTPUT: posixPath(join(out, 'output')),
        GITHUB_STEP_SUMMARY: posixPath(join(out, 'summary')),
        ...env,
      },
    });
    const outputs = Object.fromEntries(
      readFileSync(join(out, 'output'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => l.split('=')),
    );
    return { status: r.status, log: r.stdout + r.stderr, outputs, summary: readFileSync(join(out, 'summary'), 'utf8') };
  };

  /** A pull request that adds `New.sol` to a project with one old finding, as actions/checkout leaves it. */
  const pullRequest = () => {
    const origin = project({ 'foundry.toml': '', 'src/Vault.sol': vault(), 'src/IToken.sol': token });
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true'); // as on GitHub
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'one');
    const base = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'checkout', '-qb', 'feature');
    write(origin, { 'src/New.sol': vault('New') });
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'two');
    git(origin, 'checkout', '-q', '--detach', 'main');
    git(origin, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
    git(origin, 'branch', 'merged');
    const clone = join(project({}), 'clone');
    git(origin, 'clone', '-q', '--depth', '1', '--branch', 'merged', pathToFileURL(origin).href, clone);
    return { base, clone };
  };

  it('checks a whole project, writes every report, and leaves failing to the last step', () => {
    const { clone } = pullRequest();
    const r = act(clone, { FAIL_ON: 'medium' });
    expect(r.status).toBe(0);
    expect(r.outputs).toEqual({ sarif: 'vaultlint.sarif', html: 'vaultlint.html', code: '1' });
    expect(r.log).toContain('::error::vaultlint found something at or above "medium".');
    expect(r.log).not.toContain('::warning');
    expect(r.summary).toContain('### vaultlint: 2 findings');
    const uris = JSON.parse(readFileSync(join(clone, 'vaultlint.sarif'), 'utf8')).runs[0].results.map(
      (x: any) => x.locations[0].physicalLocation.artifactLocation.uri,
    );
    expect(uris).toEqual(['src/New.sol', 'src/Vault.sol']);
    expect(act(clone, {}).outputs.code).toBe('0');
  });

  it('checks only what a pull request changes, and puts notes on its lines', () => {
    const { base, clone } = pullRequest();
    const r = act(clone, { ONLY_CHANGED: 'true', BASE: base, UPLOAD_SARIF: 'false', FAIL_ON: 'medium' });
    expect(r.log).toContain('::warning file=src/New.sol,line=15,title=ERC20-UNCHECKED (medium)::');
    expect(r.log).not.toContain('src/Vault.sol');
    expect(r.outputs.code).toBe('1');
    // Without a pull request there is nothing to compare with, and everything is checked.
    expect(act(clone, { ONLY_CHANGED: 'true' }).summary).toContain('2 findings');
  });

  it('takes several files, folders and patterns, and says when it could not check them', () => {
    const { clone } = pullRequest();
    expect(act(clone, { FILES: 'src/N*.sol src/**/V*.sol', INCLUDE: 'vendor', ANNOTATIONS: 'true' }).log.match(/^::warning/gm)).toHaveLength(2);
    const r = act(clone, { FILES: 'contracts' });
    expect(r.outputs.code).toBe('2');
    expect(r.log).toContain('::error::vaultlint could not check everything.');
  });

  it('reads every setting that action.yml passes on', () => {
    const action = readFileSync('action.yml', 'utf8');
    const script = readFileSync('scripts/action.sh', 'utf8');
    const passed = [...action.matchAll(/^ {8}([A-Z_]+): \$\{\{/gm)].map((m) => m[1]);
    expect(passed).toHaveLength(8);
    for (const name of passed) expect(script).toContain(`\${${name}:-`);
    const inputs = [...action.slice(0, action.indexOf('\noutputs:')).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);
    for (const [, name] of action.matchAll(/inputs\.([\w-]+)/g)) expect(inputs).toContain(name);
    for (const [, name] of readFileSync('examples/vaultlint.yml', 'utf8').matchAll(/^ {10}([\w-]+): /gm)) expect([...inputs, 'submodules']).toContain(name);
  });
});
