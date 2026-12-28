import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { check, diskStore, memoryStore, runJob } from '../src/check';
import { parseConfig } from '../src/config';
import { loadProject } from '../src/project';
import { bundle, cleanUp, project, token, vault, vaultlint, write } from './temp';

afterAll(cleanUp);
afterEach(() => vi.unstubAllGlobals());

const foundry = (more: Record<string, string> = {}) =>
  project({ 'foundry.toml': '[profile.default]\n', 'src/Vault.sol': vault(), 'src/IToken.sol': token, ...more });
const json = async (cwd: string, ...args: string[]) => {
  const r = await vaultlint(cwd, ['audit', '--format', 'json', '--fail-on', 'none', ...args]);
  return { ...r, findings: r.out ? (JSON.parse(r.out).findings as Array<{ rule: string; file: string; line: number; severity: string; id: string }>) : [] };
};
const at = (findings: Array<{ file: string; line: number }>) => findings.map((f) => `${f.file}:${f.line}`);
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  });

describe('vaultlint without arguments', () => {
  it('checks the project it is started in, also from a folder inside it', async () => {
    const root = foundry({ 'src/mocks/M.sol': vault('M') });
    const top = await vaultlint(root, []);
    expect(top.code).toBe(0); // medium, and the threshold is high
    expect(top.out).toContain('MEDIUM   ERC20-UNCHECKED\n         src/Vault.sol:15  Vault.pay\n         > token.transfer(to, 1);');
    expect(top.out).toContain('1 finding (0 critical, 0 high, 1 medium, 0 low)');
    expect(top.err).toMatch(/Checked 2 files in \d+\.\d s \(solc 0\.8\.\d+\)\./);
    expect(top.err).toContain('Left out 1 test, script or mock file.');
    expect((await vaultlint(join(root, 'src'), ['audit'])).out).toContain(' Vault.sol:15 ');
  });

  it('checks every project of a repository', async () => {
    const root = project({
      'packages/a/foundry.toml': '',
      'packages/a/src/Vault.sol': vault(),
      'packages/a/src/IToken.sol': token,
      'packages/b/hardhat.config.ts': '',
      'packages/b/contracts/Vault.sol': vault(),
      'packages/b/contracts/IToken.sol': token,
    });
    expect(at((await json(root)).findings)).toEqual(['packages/a/src/Vault.sol:15', 'packages/b/contracts/Vault.sol:15']);
    expect(at((await json(root, 'packages/b')).findings)).toEqual(['packages/b/contracts/Vault.sol:15']);
  });

  it('shows the help where there is no project, and says so when there are no contracts', async () => {
    const none = project({ 'readme.txt': '' });
    expect(await vaultlint(none, [])).toMatchObject({ code: 0, err: '', out: expect.stringContaining('vaultlint explain <rule>') });
    const r = await vaultlint(project({ 'foundry.toml': '' }), ['audit']);
    expect(r).toMatchObject({ code: 2, out: '' });
    expect(r.err).toContain('No Solidity files in src/');
    expect((await vaultlint(project({ 'package.json': '{}' }), ['audit'])).err).toContain('Name the files or the folder');
  });
});

describe('what to check', () => {
  it('can be a file, a folder, a pattern, or a path with backslashes on Windows', async () => {
    const root = foundry({
      'src/sub/Other.sol': vault('Other', { imports: 'import {IToken} from "../IToken.sol";' }),
      'test/T.sol': vault('T', { imports: 'import {IToken} from "../src/IToken.sol";' }),
    });
    const one = ['src/Vault.sol:15'];
    expect(at((await json(root, 'src/Vault.sol')).findings)).toEqual(one);
    expect(at((await json(root, join(root, 'src', 'Vault.sol'))).findings)).toEqual(one);
    expect(at((await json(root, `src${sep}Vault.sol`)).findings)).toEqual(one);
    expect(at((await json(root, 'src/*.sol')).findings)).toEqual(one);
    expect(at((await json(root, 'src/**/{Vault,Other}.sol')).findings)).toEqual([...one, 'src/sub/Other.sol:15']);
    expect(at((await json(root, 'src/sub')).findings)).toEqual(['src/sub/Other.sol:15']);
    expect(at((await json(root, 'test/T.sol')).findings)).toEqual(['test/T.sol:15']);
    expect(at((await json(root, 'test')).findings)).toEqual(['test/T.sol:15']);
    // From elsewhere, the project's own settings still count.
    expect(at((await json(join(root, 'test'), '../src/Vault.sol')).findings)).toEqual(['../src/Vault.sol:15']);
    // The word "audit" may be left out.
    expect((await vaultlint(root, ['src/Vault.sol', '--format', 'compact'])).out).toBe(
      'src/Vault.sol:15: medium: ERC20-UNCHECKED: Return value of token.transfer(…) is ignored.\n',
    );
  });

  it('is explained when it cannot be found', async () => {
    const root = foundry({ 'src/Old.vy': '' });
    const err = async (...args: string[]) => {
      const r = await vaultlint(root, args);
      expect(r.code).toBe(2);
      return r.err;
    };
    expect(await err('audit', 'src/Nope.sol')).toContain('There is no src/Nope.sol in');
    expect(await err('audit', 'src/*Nope.sol')).toContain('No Solidity file matches src/*Nope.sol');
    expect(await err('audit', 'src/Old.vy')).toContain('does not read Vyper');
    expect(await err('audit', '--remap', 'solmate')).toContain('Write prefix=path');
    expect(await err('adit')).toContain('Did you mean vaultlint audit?');
    expect(await err('explain')).toContain('Which rule?');
    expect(await err('explain', '4626-ATUH')).toContain('Did you mean 4626-AUTH?');
    expect(await err('audit', '--nope')).toContain('--nope');
    // These used to pass in silence, and a gate that never closes is worse than none.
    expect(await err('audit', '--fail-on', 'hihg')).toContain('did you mean high?');
    expect(await err('audit', '--format', 'xml')).toContain('one of text, compact');
    expect(await err('audit', '--report', 'everything')).toContain('one of critical, high, medium, low');
    expect(await err('audit', '--jobs', '0')).toContain('from 1 to 99');
    expect(await err('invariants')).toContain('--vault MyVault');
  });

  it('answers questions about itself', async () => {
    const root = project({});
    expect((await vaultlint(root, ['--version'], { version: '9.9.9' })).out).toBe('9.9.9\n');
    expect((await vaultlint(root, ['--help'])).out).toContain('--write-baseline');
    expect((await vaultlint(root, ['audit', '--help'])).out).toContain('--write-baseline');
    expect((await vaultlint(root, ['rules'])).out).toContain('4626-AUTH                critical');
    expect((await vaultlint(root, ['explain', '4626-auth'])).out).toContain('YieldCore');
    expect((await vaultlint(root, ['invariants', '--help'])).code).toBe(0);
    const made = await vaultlint(root, ['invariants', '--vault', 'V', '--import', '../src/V.sol', '--out', 'test/V.t.sol']);
    expect(made).toMatchObject({ code: 0, err: 'Wrote test/V.t.sol\n' });
    expect(readFileSync(join(root, 'test/V.t.sol'), 'utf8')).toContain('import');
    const async = await vaultlint(root, ['invariants', '--async', '--vault', 'V', '--import', '../src/V.sol', '--fulfill', 'v.f();']);
    expect(async.out).toContain('v.f();');
  });
});

describe('when something cannot be checked', () => {
  it('the rest still is, and the run does not pass', async () => {
    const root = foundry({
      'src/Lost.sol': vault('Lost', { imports: 'import {IToken} from "solmate/IToken.sol";\nimport "solmate/Other.sol";' }),
      'src/Uses.sol': 'pragma solidity ^0.8.20;\nimport "./Lost.sol";\ncontract Uses is Lost {}\n',
      'src/Typo.sol': 'pragma solidity ^0.8.20;\ncontract Typo { uint256 x = y; }\n',
      '.gitmodules': '[submodule "s"]\n  path = lib/solmate\n',
      'lib/other/a': '',
    });
    const r = await vaultlint(root, ['audit']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('src/Vault.sol:15');
    expect(r.err).toContain(
      'Not checked: src/Lost.sol, src/Uses.sol\nsrc/Lost.sol:4 imports "solmate/IToken.sol", and there is no such file. 1 more import is missing in the same way.',
    );
    expect(r.err).toContain('git submodule update --init --recursive');
    expect(r.err).toContain('Not checked: src/Typo.sol\nDeclarationError: Undeclared identifier.');
    expect(r.err).toContain('Checked 2 files');
    const parsed = JSON.parse((await vaultlint(root, ['audit', '--format', 'json'])).out);
    expect(parsed.notChecked.map((p: { files: string[] }) => p.files)).toEqual([['src/Lost.sol', 'src/Uses.sol'], ['src/Typo.sol']]);
  });

  it('says that a compiler is needed and cannot be fetched', async () => {
    vi.stubGlobal('fetch', async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    });
    vi.stubEnv('XDG_CACHE_HOME', project({}));
    const root = foundry({ 'src/Vault.sol': vault('Vault', { pragma: '^0.7.0' }) });
    const r = await vaultlint(root, ['audit', 'src/Vault.sol']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('src/Vault.sol needs a compiler older than 0.8. binaries.soliditylang.org could not be reached (ENOTFOUND)');
    const deployed = await vaultlint(root, ['audit', '--address', `0x${'1'.repeat(40)}`]);
    expect(deployed.err).toContain('sourcify.dev could not be reached (ENOTFOUND)');
    vi.unstubAllEnvs();
  });

  it('picks an official compiler by the pragmas and the project, and says when none fits', async () => {
    const builds = ['0.6.12', '0.7.5', '0.7.6'].map((v) => ({ path: `soljson-v${v}.js`, longVersion: `${v}+commit.1`, sha256: '0x' }));
    const releases = Object.fromEntries(builds.map((b) => [b.longVersion.split('+')[0], b.path]));
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url.split('/').at(-1)!);
      return new Response(url.endsWith('list.json') ? JSON.stringify({ builds, releases }) : 'not the compiler');
    });
    vi.stubEnv('XDG_CACHE_HOME', project({}));
    const old = { 'src/Vault.sol': vault('Vault', { pragma: '^0.7.0' }), 'src/IToken.sol': token.replace('^0.8.20', '>=0.6.0 <0.9.0') };
    const newest = await vaultlint(foundry(old), ['audit']);
    expect(asked).toEqual(['list.json', 'soljson-v0.7.6.js']);
    // Whatever was sent, it is not run unless its hash is the published one.
    expect(newest.err).toContain('soljson-v0.7.6.js does not match its published SHA-256 hash.');
    await vaultlint(foundry({ ...old, 'foundry.toml': '[profile.default]\nsolc = "0.7.5"\n' }), ['audit']);
    expect(asked.slice(2)).toEqual(['soljson-v0.7.5.js']);
    const never = await vaultlint(foundry({ ...old, 'src/IToken.sol': token.replace('^0.8.20', '^0.6.0') }), ['audit']);
    expect(never.err).toContain('No Solidity version fits every pragma behind src/Vault.sol: ^0.6.0, ^0.7.0.');
    vi.unstubAllEnvs();
  });

  it('refuses what makes no sense for a deployed contract', async () => {
    const root = project({});
    const address = `0x${'1'.repeat(40)}`;
    expect((await vaultlint(root, ['audit', '--address', address, '--fix'])).err).toContain('already deployed');
    expect((await vaultlint(root, ['audit', '--address', address, 'a.sol'])).err).toContain('not both');
    expect((await vaultlint(root, ['audit', '--address', address, '--chain', 'moon'])).err).toContain('Unknown chain "moon"');
    expect((await vaultlint(root, ['audit', '--address', ''])).err).toContain('needs an address');
    expect((await vaultlint(root, ['audit', '--address', '0x1'])).err).toContain('is not an address');
  });

  it('says when nothing here looks like a vault', async () => {
    const root = project({ 'foundry.toml': '', 'src/A.sol': 'pragma solidity ^0.8.0; contract A { uint256 public x; }' });
    const r = await vaultlint(root, ['audit']);
    expect(r).toMatchObject({ code: 0, out: 'No findings.\n' });
    expect(r.err).toContain('None of these files looks like a vault');
  });
});

describe('a deployed contract', () => {
  it('is fetched, checked and reported', async () => {
    const source = `${token}\n${vault('Live', { imports: '' }).replace(/.*pragma[^\n]*\n/s, '')}`;
    vi.stubGlobal('fetch', async () =>
      Response.json({
        sources: { 'src/Live.sol': { content: source } },
        compilation: { language: 'Solidity', compilerVersion: '0.8.24+commit.1', fullyQualifiedName: 'src/Live.sol:Live' },
      }),
    );
    const r = await vaultlint(project({}), ['audit', '--address', `0x${'1'.repeat(40)}`, '--chain', 'base', '--fail-on', 'medium']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Live  0x1111');
    expect(r.out).toContain('ERC20-UNCHECKED');
  });
});

describe('vaultlint.json', () => {
  it('switches rules off, changes severities, and does both per path', async () => {
    const root = foundry({
      'src/legacy/Old.sol': vault('Old', { imports: 'import {IToken} from "../IToken.sol";' }),
      'src/gone/Gone.sol': vault('Gone', { imports: 'import {IToken} from "../IToken.sol";' }),
      'vaultlint.json': JSON.stringify({
        failOn: 'medium',
        exclude: ['src/gone/**'],
        rules: { 'ERC20-UNCHECKED': 'critical' },
        overrides: [{ files: ['src/legacy/**'], rules: { 'ERC20-UNCHECKED': 'low' } }],
      }),
    });
    expect((await json(root)).findings.map((f) => `${f.file} ${f.severity}`)).toEqual(['src/Vault.sol critical', 'src/legacy/Old.sol low']);
    expect((await vaultlint(root, ['audit'])).code).toBe(1);
    expect((await vaultlint(root, ['audit', '--fail-on', 'none'])).code).toBe(0);
    expect((await json(root, '--report', 'medium')).findings).toHaveLength(1);
    write(root, { 'vaultlint.json': JSON.stringify({ rules: { 'ERC20-UNCHECKED': 'off' } }) });
    expect((await json(root)).findings).toEqual([]);
  });

  it('says which files are meant, and where their libraries are, relative to itself', async () => {
    const root = project({
      'vaultlint.json': JSON.stringify({
        files: ['packages/a/src', 'packages/a/more/*.sol'],
        remappings: ['t/=packages/shared/'],
        libs: ['vendor'],
        report: 'high',
      }),
      '.git/HEAD': '',
      'packages/a/src/Vault.sol': vault('Vault', { imports: 'import {IToken} from "t/IToken.sol"; import "pack/P.sol";' }),
      'packages/a/more/More.sol': vault('More', { imports: 'import {IToken} from "t/IToken.sol";' }),
      'packages/a/else/Else.sol': 'broken',
      'packages/shared/IToken.sol': token,
      'vendor/pack/P.sol': '',
    });
    const r = await json(root, '--report', 'low');
    expect(r.code).toBe(0);
    expect(at(r.findings)).toEqual(['packages/a/more/More.sol:15', 'packages/a/src/Vault.sol:15']);
    expect((await json(root)).findings).toEqual([]);
  });

  it('is checked itself, with a guess at what was meant', () => {
    const wrong = (value: unknown) => () => parseConfig(typeof value === 'string' ? value : JSON.stringify(value), 'vaultlint.json');
    expect(wrong('{')).toThrow(/vaultlint\.json: not valid JSON/);
    expect(wrong([])).toThrow(/expected an object/);
    expect(wrong({ rule: {} })).toThrow(/no setting "rule", did you mean "rules"\?/);
    expect(wrong({ somethingelse: {} })).toThrow(/There are "files"/);
    expect(wrong({ rules: { '4626-DONATE': 'off' } })).toThrow(/did you mean "4626-DONATION"\?/);
    expect(wrong({ rules: { nonsense: 'off' } })).toThrow(/vaultlint rules lists them/);
    expect(wrong({ rules: { '4626-NAV': 'mild' } })).toThrow(/rules\.4626-NAV" is "mild"/);
    expect(wrong({ rules: [] })).toThrow(/has to be an object/);
    expect(wrong({ failOn: 'never' })).toThrow(/"failOn" is "never"/);
    expect(wrong({ exclude: 'src' })).toThrow(/"exclude" has to be a list of strings/);
    expect(wrong({ overrides: {} })).toThrow(/"overrides" has to be a list/);
    expect(wrong({ overrides: [{ rules: {} }] })).toThrow(/overrides\[0\] needs "files"/);
    expect(parseConfig('{ "$schema": "x", "baseline": "b.json" }', 'vaultlint.json')).toMatchObject({ baseline: 'b.json', rules: {} });
  });
});

describe('a baseline', () => {
  it('hides what was accepted, survives edits elsewhere, and shows what is new', async () => {
    const root = foundry();
    const wrote = await vaultlint(root, ['audit', '--write-baseline', '--fail-on', 'low']);
    expect(wrote.code).toBe(0);
    expect(wrote.err).toContain('Wrote vaultlint-baseline.json with 1 finding.');
    const file = join(root, 'vaultlint-baseline.json');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.findings).toEqual([
      { id: expect.stringMatching(/^[0-9a-f]{16}$/), rule: 'ERC20-UNCHECKED', file: 'src/Vault.sol', where: 'Vault.pay', code: 'token.transfer(to, 1);' },
    ]);

    // Lines added above, and other indentation.
    writeFileSync(
      join(root, 'src/Vault.sol'),
      vault().replace('contract Vault', '// more\n// lines\ncontract Vault').replace('        token.transfer', '\ttoken.transfer'),
    );
    const same = await vaultlint(root, ['audit', '--fail-on', 'low']);
    expect(same).toMatchObject({ code: 0, out: 'No findings.\n' });
    expect(same.err).toContain('1 known finding not shown (--no-baseline shows it).');
    expect((await json(root, '--no-baseline')).findings).toHaveLength(1);

    // The same mistake a second time is new, also when the line reads the same.
    writeFileSync(join(root, 'src/Vault.sol'), vault().replace('token.transfer(to, 1);', 'token.transfer(to, 1);\n        token.transfer(to, 1);'));
    expect(at((await json(root)).findings)).toEqual(['src/Vault.sol:16']);

    // A reason written by hand stays, and what is gone is mentioned and dropped.
    saved.findings[0].reason = 'only our own token';
    writeFileSync(file, JSON.stringify(saved));
    await vaultlint(root, ['audit', '--write-baseline']);
    expect(
      JSON.parse(readFileSync(file, 'utf8'))
        .findings.map((f: { reason?: string }) => f.reason)
        .sort(),
    ).toEqual(['only our own token', undefined]);
    writeFileSync(join(root, 'src/Vault.sol'), vault());
    expect((await vaultlint(root, ['audit'])).err).toContain('1 finding in vaultlint-baseline.json is gone from the code.');
    // Another file is checked: nothing is said, and nothing is lost.
    expect((await vaultlint(root, ['audit', 'src/IToken.sol'])).err).not.toContain('gone');
    await vaultlint(root, ['audit', 'src/IToken.sol', '--write-baseline']);
    expect(JSON.parse(readFileSync(file, 'utf8')).findings).toHaveLength(2);
  });

  it('can be somewhere else, and is not guessed at when it is broken', async () => {
    const root = foundry({ 'vaultlint.json': '{ "baseline": "security/known.json" }', 'security/readme': '' });
    await vaultlint(root, ['audit', '--write-baseline']);
    expect(existsSync(join(root, 'security/known.json'))).toBe(true);
    expect((await json(root)).findings).toEqual([]);
    expect((await json(root, '--baseline', 'other.json')).findings).toHaveLength(1);
    writeFileSync(join(root, 'security/known.json'), '{');
    expect((await vaultlint(root, ['audit'])).err).toContain('not valid JSON');
    writeFileSync(join(root, 'security/known.json'), '{}');
    expect((await vaultlint(root, ['audit'])).err).toContain('is not a vaultlint baseline');
  });

  it('gives SARIF results the same name from run to run', async () => {
    const root = foundry();
    const sarif = async () => JSON.parse((await vaultlint(root, ['audit', '--format', 'sarif'])).out).runs[0];
    const first = await sarif();
    writeFileSync(join(root, 'src/Vault.sol'), `// moved\n${vault()}`);
    const second = await sarif();
    expect(second.results[0].partialFingerprints).toEqual(first.results[0].partialFingerprints);
    expect(second.results[0].locations[0].physicalLocation.region.startLine).toBe(16);
    expect(first.tool.driver.rules[0].help.markdown).toContain('```solidity');
  });
});

describe('--changed', () => {
  it('checks what differs from a commit, and what is built on it', async () => {
    const root = foundry({
      'src/Base.sol': 'pragma solidity ^0.8.20;\ncontract Base { uint256 internal b; }\n',
      'src/Child.sol': vault('Child', { imports: 'import {IToken} from "./IToken.sol";\nimport "./Base.sol";' }),
    });
    git(root, 'init', '-q');
    // Before the first commit everything is new.
    expect(at((await json(root, '--changed')).findings)).toEqual(['src/Child.sol:16', 'src/Vault.sol:15']);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'one');
    const nothing = await vaultlint(root, ['audit', '--changed']);
    expect(nothing).toMatchObject({ code: 0, out: 'No findings.\n' });
    expect(nothing.err).toContain('No contract is affected by what changed since HEAD.');

    appendFileSync(join(root, 'src/Base.sol'), '// touched\n');
    expect(at((await json(root, '--changed')).findings)).toEqual(['src/Child.sol:16']);
    git(root, 'checkout', '-qb', 'feature');
    git(root, 'commit', '-qam', 'two');
    write(root, { 'src/New.sol': vault('New') });
    expect(at((await json(root, '--changed')).findings)).toEqual(['src/New.sol:15']);
    expect(at((await json(root, '--changed-since', 'HEAD~1')).findings)).toEqual(['src/Child.sol:16', 'src/New.sol:15']);
    // New settings can change every result.
    write(root, { 'remappings.txt': 'a/=lib/a/\n' });
    expect((await json(root, '--changed')).findings).toHaveLength(3);

    const unknown = await vaultlint(root, ['audit', '--changed-since', 'origin/main']);
    expect(unknown).toMatchObject({ code: 2, err: expect.stringContaining('git fetch --depth=1 origin main') });
  });

  it('sees the packages next to a project, a new version of a library, and nothing of the neighbours', async () => {
    const repo = project({
      'shared/IToken.sol': token,
      'a/foundry.toml': '[profile.default]\nremappings = ["shared/=../shared/"]\n',
      'a/src/Vault.sol': vault('Vault', { imports: 'import {IToken} from "shared/IToken.sol";' }),
      'a/lib/dep/D.sol': 'pragma solidity ^0.8.20;\ncontract D {}\n',
      'a/src/Uses.sol': vault('Uses', { imports: 'import {IToken} from "shared/IToken.sol"; import "dep/D.sol";' }),
      'b/foundry.toml': '',
      'package-lock.json': '{}',
    });
    const a = join(repo, 'a');
    git(repo, 'init', '-q');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'one');
    const changed = async (path: string) => {
      appendFileSync(join(repo, path), '\n');
      const { findings, code } = await json(a, '--changed');
      expect(code).toBe(0);
      git(repo, 'checkout', '-q', '.');
      return at(findings);
    };
    const both = ['src/Uses.sol:15', 'src/Vault.sol:15'];
    expect(await changed('shared/IToken.sol')).toEqual(both);
    expect(await changed('a/lib/dep/D.sol')).toEqual(['src/Uses.sol:15']);
    expect(await changed('package-lock.json')).toEqual(both);
    expect(await changed('b/foundry.toml')).toEqual([]);
  });

  it('needs a git repository', async () => {
    vi.stubEnv('GIT_CEILING_DIRECTORIES', '/');
    const root = foundry();
    const r = await vaultlint(root, ['audit', '--changed']);
    vi.unstubAllEnvs();
    expect(r).toMatchObject({ code: 2, err: expect.stringContaining('is not in a git repository') });
  });
});

describe('results from last time', () => {
  it('are used for what did not change, and for the same build only', async () => {
    const root = foundry({ 'src/Other.sol': 'pragma solidity ^0.8.20;\ncontract Other { uint256 public x; }\n' });
    const cache = project({});
    const run = async (build = 'one', ...args: string[]) => (await vaultlint(root, ['audit', ...args], { build, cache })).err;
    expect(await run()).not.toContain('since last time');
    expect(await run()).toContain('nothing changed since last time');
    appendFileSync(join(root, 'src/Other.sol'), '// touched\n');
    expect(await run()).toContain('1 of 2 parts changed since last time');
    expect(await run('two')).not.toContain('since last time');
    expect(await run('two', '--no-cache')).not.toContain('since last time');
    // An interface that a contract imports counts as well.
    appendFileSync(join(root, 'src/IToken.sol'), '// touched\n');
    expect(await run('two')).toContain('1 of 2 parts changed since last time');
    // A damaged file is as good as none.
    for (const f of readdirSync(join(cache, 'results'))) writeFileSync(join(cache, 'results', f), '{');
    expect(await run('two')).not.toContain('since last time');
  });

  it('do not pile up for ever, and do no harm when they cannot be written', () => {
    const dir = join(project({}), 'results');
    const store = diskStore(dir);
    for (let i = 0; i < 401; i++) store.set(`k${i}`, []);
    expect(readdirSync(dir)).toHaveLength(301);
    expect(store.get('k400')).toEqual([]);
    const blocked = join(project({ file: '' }), 'file');
    diskStore(blocked).set('a', []);
    expect(diskStore(blocked).get('a')).toBeUndefined();
    const memory = memoryStore();
    memory.set('a', []);
    expect(memory.get('a')).toEqual([]);
  });
});

describe('reports', () => {
  it('for GitHub are notes on lines, without breaking the format', async () => {
    const r = await vaultlint(foundry(), ['audit', '--format', 'github']);
    const [first] = r.out.split('\n');
    expect(first).toMatch(
      /^::warning file=src\/Vault\.sol,line=15,title=ERC20-UNCHECKED \(medium\)::Return value of token\.transfer\(…\) is ignored\.%0A%0ASome tokens/,
    );
    expect(r.out).toContain('1 finding');
  });

  it('can be written to folders that do not exist yet, in color to a terminal only', async () => {
    const root = foundry();
    await vaultlint(root, ['audit', '--out', 'reports/a.txt', '--sarif', 'reports/b/c.sarif', '--html', 'reports/d.html', '--markdown', 'reports/e.md'], {
      color: true,
    });
    expect(readFileSync(join(root, 'reports/a.txt'), 'utf8')).not.toContain('\x1b[');
    expect(JSON.parse(readFileSync(join(root, 'reports/b/c.sarif'), 'utf8')).version).toBe('2.1.0');
    expect(readFileSync(join(root, 'reports/d.html'), 'utf8')).toContain('<!');
    expect(readFileSync(join(root, 'reports/e.md'), 'utf8')).toContain('| medium |');
    expect((await vaultlint(root, ['audit'], { color: true })).out).toContain('\x1b[33mMEDIUM  \x1b[0m');
  });

  it('do not pass on control characters from the code', async () => {
    const root = foundry({ 'src/Vault.sol': vault().replace('token.transfer(to, 1);', 'token.transfer(to, 1); // \x1b[2J\x07') });
    expect((await vaultlint(root, ['audit'])).out).not.toMatch(/[^\P{Cc}\n]/u);
  });
});

describe('--fix', () => {
  it('writes into the files it was given, with their own line ends, from any folder', async () => {
    const fhe = readFileSync('fixtures/PlainVaults.sol', 'utf8').replace(/\r?\n/g, '\r\n');
    const root = project({
      'foundry.toml': `[profile.default]\nremappings = ["@openzeppelin/=${join(process.cwd(), 'node_modules/@openzeppelin').replaceAll('\\', '/')}/"]\n`,
      'src/Plain.sol': fhe,
    });
    const r = await vaultlint(join(root, 'src'), ['audit', '--fix', '--fail-on', 'none']);
    expect(r.err).toContain('Applied 2 fixes to Plain.sol');
    expect(r.out).not.toContain('4626-ROUNDING');
    const after = readFileSync(join(root, 'src/Plain.sol'), 'utf8');
    expect(after).toContain('_convertToShares(assets, Math.Rounding.Ceil)');
    expect(after.replace(/\r\n/g, '')).not.toContain('\n');
  });
});

describe('--watch', () => {
  it('checks again after a change, and stops when asked', async () => {
    const root = foundry();
    const stop = new AbortController();
    let out = '';
    const say = (t: string) => {
      out += t;
    };
    const until = async (what: () => boolean) => {
      for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 25));
      expect(what()).toBe(true);
    };
    const runs = () => out.split('Waiting for changes.').length - 1;
    const code = vaultlint(root, ['audit', '--watch'], { signal: stop.signal, out: say, err: say });
    await until(() => runs() === 1);
    expect(out).toContain('1 finding (');
    out = '';
    writeFileSync(join(root, 'notes.txt'), 'not a contract');
    writeFileSync(join(root, 'src/Vault.sol'), vault().replace('token.transfer(to, 1);', 'require(token.transfer(to, 1));'));
    await until(() => runs() === 1);
    expect(out).toContain('No findings.');
    out = '';
    // A mistake in the settings is reported, and does not end the watch.
    write(root, { 'vaultlint.json': '{' });
    await until(() => runs() === 1);
    expect(out).toContain('not valid JSON');
    stop.abort();
    expect((await code).code).toBe(0);
    const already = await vaultlint(foundry(), ['audit', '--watch'], { signal: stop.signal });
    expect(already.code).toBe(0);
  });
});

describe('large projects', () => {
  it('are split into parts that do not depend on each other', async () => {
    const root = foundry({
      'src/A.sol': 'pragma solidity ^0.8.20; import "./IToken.sol"; contract A {}',
      'src/B.sol': 'pragma solidity ^0.8.20; import "./A.sol"; contract B is A {}',
    });
    const r = await check(loadProject(root), ['src/A.sol', 'src/B.sol', 'src/Vault.sol', 'src/IToken.sol', 'src/Nope.sol']);
    expect(r.parts).toBe(2);
    expect(r.problems).toEqual([{ files: ['src/Nope.sol'], message: 'src/Nope.sol does not exist.', kind: 'missing' }]);
  });

  it('find the same with several compilers side by side, through the built command', async () => {
    const root = foundry(Object.fromEntries(['A', 'B', 'C'].map((n) => [`src/${n}.sol`, vault(n)])));
    const cli = await bundle('side-by-side');
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [cli, 'audit', '--no-cache', '--format', 'compact', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    const alone = run('--jobs', '1');
    expect(alone.trim().split('\n')).toHaveLength(4);
    expect(run('--jobs', '3')).toBe(alone);
    // A worker that cannot start only costs time.
    const r = await check(loadProject(root), ['src/A.sol', 'src/B.sol'], { jobs: 2, worker: pathToFileURL(join(root, 'nope.mjs')) });
    expect(r.jobs).toBe(2);
    expect(r.findings).toHaveLength(2);
  });

  it('keep going when the compiler itself gives up', async () => {
    const [r] = await runJob({ groups: [['a.sol']], units: { 'a.sol': 'contract A {}' }, remappings: ['broken'] });
    expect(r.findings).toEqual([]);
    expect(r.errors.join()).toContain('remapping');
  });
});

describe('the README', () => {
  const blocks = [...readFileSync('README.md', 'utf8').matchAll(/^```json\r?\n([\s\S]*?)^```/gm)].map((m) => m[1]);

  it('shows settings that are valid, and a VS Code task that reads the output', async () => {
    const [config, tasks] = blocks;
    expect(Object.keys(parseConfig(config, 'vaultlint.json').rules)).toEqual(['4626-OFFSET', 'ERC20-UNCHECKED']);
    const [task] = JSON.parse(tasks).tasks;
    const matcher = task.problemMatcher;
    const args = task.command.split(' vaultlint ')[1].split(' ');
    const stop = new AbortController();
    stop.abort();
    const { out, err } = await vaultlint(foundry(), args, { signal: stop.signal });
    const found = new RegExp(matcher.pattern.regexp).exec(out.trim())!;
    expect([found[matcher.pattern.file], found[matcher.pattern.line]]).toEqual(['src/Vault.sol', '15']);
    expect(found[matcher.pattern.message]).toContain('medium: ERC20-UNCHECKED');
    expect(err).toMatch(new RegExp(matcher.background.endsPattern, 'm'));
  });
});
