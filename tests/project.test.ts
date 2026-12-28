import { sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { check } from '../src/check';
import { globToRegExp, inside, isGlob, posix, relativeTo } from '../src/files';
import { Files, missingHint, scan } from '../src/imports';
import { findProjects, findRoot, loadProject, projectSources } from '../src/project';
import { newest, satisfies } from '../src/semver';
import { parseToml } from '../src/toml';
import { cleanUp, project, token, vault } from './temp';

afterAll(cleanUp);

describe('paths and patterns', () => {
  it('match across folders, inside names, and whole folders', () => {
    const is = (glob: string, path: string) => globToRegExp(glob).test(path);
    expect(is('src/**/*.sol', 'src/Vault.sol')).toBe(true);
    expect(is('src/**/*.sol', 'src/a/b/Vault.sol')).toBe(true);
    expect(is('src/*.sol', 'src/a/Vault.sol')).toBe(false);
    expect(is('src/{core,periphery}/*Vault?.sol', 'src/core/MyVault2.sol')).toBe(true);
    expect(is('src/legacy', 'src/legacy/Old.sol')).toBe(true);
    expect(is('./src/legacy/', 'src/legacy/Old.sol')).toBe(true);
    expect(is('src/legacy', 'src/legacy2/Old.sol')).toBe(false);
    expect(is('a.sol', 'aXsol')).toBe(false);
    expect(is('src\\*.sol', 'src/A.sol')).toBe(sep === '\\');
    expect(isGlob('src/A.sol')).toBe(false);
  });

  it('are written with forward slashes, on Windows too', () => {
    const root = project({ 'src/A.sol': '' });
    expect(relativeTo(root, `${root}${sep}src${sep}A.sol`)).toBe('src/A.sol');
    expect(relativeTo(root, root)).toBe('.');
    expect(inside(root, `${root}${sep}src`)).toBe(true);
    expect(inside(`${root}${sep}src`, root)).toBe(false);
    if (sep === '\\') {
      expect(posix('C:\\a b\\c.sol')).toBe('C:/a b/c.sol');
      // Another drive, and the same folder with a small drive letter.
      expect(inside('C:\\a', 'D:\\a\\b')).toBe(false);
      expect(relativeTo('C:\\a', 'c:\\a\\b.sol')).toBe('b.sol');
    }
  });
});

describe('foundry.toml', () => {
  it('is read with comments, lists over several lines, inline tables and tables of tables', () => {
    const t = parseToml(`
# a comment
[profile.default]
src = 'contracts' # why not
solc = "0.8.26"
optimizer = true
runs = 1_000
remappings = [
  "a/=lib/a/",   # first
  "b \\"q\\"/=lib/b/",
]
fuzz = { runs = 50, nested = { x = [1, 2] } }
fs_permissions = [{ access = "read", path = "./" }]
[profile.default.invariant]
depth = 3
[[items]]
name = "one"
[[items]]
name = "two"
[a."b.c"]
d.e = """x
y"""
when = 2026-01-01
`);
    expect(t.profile).toEqual({
      default: {
        src: 'contracts',
        solc: '0.8.26',
        optimizer: true,
        runs: 1000,
        remappings: ['a/=lib/a/', 'b "q"/=lib/b/'],
        fuzz: { runs: 50, nested: { x: [1, 2] } },
        fs_permissions: [{ access: 'read', path: './' }],
        invariant: { depth: 3 },
      },
    });
    expect(t.items).toEqual([{ name: 'one' }, { name: 'two' }]);
    expect(t.a).toEqual({ 'b.c': { d: { e: 'x\ny' }, when: '2026-01-01' } });
  });

  it('says where it is broken', () => {
    expect(() => parseToml('a = 1\nb = "x')).toThrow(/line 2: this string has no end/);
    expect(() => parseToml('a 1')).toThrow(/expected "="/);
    expect(() => parseToml('a = [1 2]')).toThrow(/expected "," or "]"/);
    expect(() => parseToml('a = {b = 1 c = 2}')).toThrow(/expected "," or "}"/);
    expect(() => parseToml('[a')).toThrow(/expected "]"/);
    expect(() => parseToml('= 1')).toThrow(/expected a name/);
    expect(() => parseToml('a =')).toThrow(/expected a value/);
    const root = project({ 'foundry.toml': 'x = [' });
    expect(() => loadProject(root)).toThrow(/foundry\.toml could not be read \(line 1/);
  });
});

describe('Solidity version ranges', () => {
  it('follow the rules of pragma solidity', () => {
    const yes = [
      '^0.8.0',
      '>=0.8.0 <0.9.0',
      '0.8.26',
      '=0.8.26',
      '~0.8.20',
      '^0.7.0 || ^0.8.0',
      '0.8',
      '0.8.x',
      '*',
      '>0.7',
      '<=0.8',
      '0.8.0 - 0.8.30',
      '>=0.6.2<0.9',
    ];
    const no = ['^0.7.0', '0.8.25', '<0.8.0', '>=0.6.0 <0.8.0', '>0.8', '>0.8.26', '~0.7.6', '0.7.0 - 0.8.1', '<=0.8.25'];
    for (const r of yes) expect([r, satisfies('0.8.26', r)]).toEqual([r, true]);
    for (const r of no) expect([r, satisfies('0.8.26', r)]).toEqual([r, false]);
    expect(satisfies('0.0.4', '^0.0.3')).toBe(false);
    expect(newest(['0.7.6', '0.6.12', '0.7.10'], ['>=0.6.0 <0.8.0', '^0.7.0'])).toBe('0.7.10');
    expect(newest(['0.7.6'], ['^0.6.0'])).toBeUndefined();
  });
});

describe('finding a project', () => {
  it('reads a Foundry project, and leaves tests, scripts, mocks and libraries out', () => {
    const root = project({
      'foundry.toml': '[profile.default]\nsolc_version = "0.8.24"\nremappings = ["b/=lib/b/"]\ntest = "checks"\n',
      'remappings.txt': '# mine\na/=lib/a/src/\n\n',
      'src/Vault.sol': vault(),
      'src/IToken.sol': token,
      'src/lib/Math.sol': token,
      'src/mocks/MockToken.sol': token,
      'src/Vault.t.sol': token,
      'src/checks/A.sol': token,
      'checks/Vault.sol': token,
      'script/Deploy.s.sol': token,
      'lib/a/src/A.sol': token,
    });
    const p = loadProject(root);
    expect(p).toMatchObject({ kind: 'foundry', sources: ['src'], libs: ['lib'], remappings: ['a/=lib/a/src/', 'b/=lib/b/'], solc: ['0.8.24'] });
    expect(projectSources(p)).toEqual({
      files: ['src/IToken.sol', 'src/Vault.sol', 'src/checks/A.sol', 'src/lib/Math.sol'],
      skipped: ['src/Vault.t.sol', 'src/mocks/MockToken.sol'],
    });
    expect(findRoot(`${root}/src/lib`)).toBe(root);
  });

  it('uses the Foundry profile that is active', () => {
    const root = project({ 'foundry.toml': '[profile.default]\nsrc = "a"\nlibs = ["x"]\n[profile.ci]\nsrc = "b/"\n' });
    process.env.FOUNDRY_PROFILE = 'ci';
    try {
      expect(loadProject(root)).toMatchObject({ sources: ['b'], libs: ['x'] });
    } finally {
      delete process.env.FOUNDRY_PROFILE;
    }
  });

  it('reads a Hardhat config without running it', () => {
    const root = project({
      'hardhat.config.ts': `throw new Error("not to be run"); // version: "0.1.0"
export default { solidity: { compilers: [{ version: "0.8.25" }, { version: '0.6.6' }] }, paths: { sources: "./protocol/", tests: "x" }, url: "http://x" };`,
      'protocol/Vault.sol': vault(),
    });
    expect(loadProject(root)).toMatchObject({ kind: 'hardhat', sources: ['protocol'], libs: ['node_modules'], solc: ['0.8.25', '0.6.6'] });
    const plain = project({ 'hardhat.config.js': 'module.exports = { solidity: "0.8.28" }' });
    expect(loadProject(plain)).toMatchObject({ sources: ['contracts'], solc: ['0.8.28'] });
  });

  it('joins the two when a repository has both', () => {
    const root = project({ 'foundry.toml': '[profile.default]\n', 'hardhat.config.ts': 'export default { solidity: "0.8.19" }', 'contracts/A.sol': token });
    expect(loadProject(root)).toMatchObject({ kind: 'foundry', sources: ['contracts'], libs: ['lib', 'node_modules'], solc: ['0.8.19'] });
  });

  it('finds several projects in one repository', () => {
    const root = project({
      'package.json': '{}',
      'packages/a/foundry.toml': '',
      'packages/b/hardhat.config.ts': '',
      'packages/b/node_modules/c/foundry.toml': '',
      'packages/a/lib/d/foundry.toml': '',
    });
    expect(findProjects(root).map((p) => relativeTo(root, p))).toEqual(['packages/a', 'packages/b']);
    expect(findRoot(root)).toBe(root);
  });
});

describe('imports', () => {
  it('are found in every form, and not in comments or strings', () => {
    const s = scan(`// import "./comment.sol";
pragma solidity >=0.8.0 <0.9.0;
import "./a.sol";
import './b.sol' ;
import "./c.sol" as C;
import * as D from "./d.sol";
import {
  X, // one
  Y as Z
} from "./e.sol"; /* import "./block.sol"; */
library L { function f() internal pure returns (string memory) { return 'import "./string.sol";'; } }
`);
    expect(s.imports).toEqual([
      { path: './a.sol', line: 3 },
      { path: './b.sol', line: 4 },
      { path: './c.sol', line: 5 },
      { path: './d.sol', line: 6 },
      { path: './e.sol', line: 7 },
    ]);
    expect(s).toMatchObject({ pragmas: ['>=0.8.0 <0.9.0'], code: true, vault: false });
    expect(scan('interface IV { function convertToAssets(uint256 s) external view returns (uint256); }')).toMatchObject({ code: false, vault: true });
    expect(scan('function free(uint256 a) pure returns (uint256) { return a; }').code).toBe(true);
    expect(scan('struct S { uint256 a; }').code).toBe(false);
  });

  it('are resolved the way forge and Hardhat do it, under one name per file', () => {
    const root = project({
      'foundry.toml': '[profile.default]\nlibs = ["lib", "node_modules"]\nremappings = ["@oz/=lib/openzeppelin/contracts/", "lib/a/:special/=lib/a/other/"]',
      'src/Vault.sol':
        'import "@oz/ERC20.sol"; import "solmate/tokens/T.sol"; import "a/A.sol"; import "@scope/pkg/P.sol"; import "src/B.sol"; import "../lib/solmate/src/tokens/T.sol";',
      'src/B.sol': '',
      'lib/openzeppelin/contracts/ERC20.sol': 'import "./IERC20.sol";',
      'lib/openzeppelin/contracts/IERC20.sol': '',
      'lib/solmate/src/tokens/T.sol': '',
      'lib/a/src/A.sol': 'import "solmate/tokens/T.sol"; import "inner/I.sol"; import "mapped/M.sol"; import "special/S.sol"; import "src/Own.sol";',
      'lib/a/src/Own.sol': '',
      'lib/a/other/S.sol': '',
      'lib/a/remappings.txt': 'mapped/=lib/deep/x/',
      'lib/a/lib/deep/x/M.sol': '',
      'lib/a/lib/inner/src/I.sol': '',
      'lib/a/lib/solmate/src/tokens/T.sol': '',
      'node_modules/@scope/pkg/P.sol': '',
    });
    const files = new Files(loadProject(root));
    expect([...files.closure(['src/Vault.sol'])].sort()).toEqual(
      [
        'lib/a/lib/deep/x/M.sol',
        'lib/a/lib/inner/src/I.sol',
        'lib/a/other/S.sol',
        'lib/a/src/A.sol',
        'lib/a/src/Own.sol',
        'lib/openzeppelin/contracts/ERC20.sol',
        'lib/openzeppelin/contracts/IERC20.sol',
        // The project's solmate, for the library a as well.
        'lib/solmate/src/tokens/T.sol',
        'node_modules/@scope/pkg/P.sol',
        'src/B.sol',
        'src/Vault.sol',
      ].sort(),
    );
    expect(files.missing).toEqual([]);
    const all = files.remappingsFor(files.closure(['src/Vault.sol']));
    expect(all).toContain('solmate/tokens/T.sol=lib/solmate/src/tokens/T.sol');
    expect(all).toContain('src/Own.sol=lib/a/src/Own.sol');
    expect(all.some((r) => r.startsWith('src/B.sol'))).toBe(false);
  });

  it('keep two libraries apart that use one name for two files', async () => {
    const root = project({
      'foundry.toml': '[profile.default]\nremappings = ["lib/b/:dep/=lib/dep2/"]',
      'src/Vault.sol': 'pragma solidity ^0.8.0; import {A} from "a/A.sol"; import {B} from "b/B.sol"; contract Vault is A, B {}',
      'lib/a/A.sol': 'pragma solidity ^0.8.0; import {One} from "dep/D.sol"; contract A is One {}',
      'lib/b/B.sol': 'pragma solidity ^0.8.0; import {Two} from "dep/D.sol"; contract B is Two {}',
      'lib/dep/D.sol': 'pragma solidity ^0.8.0; contract One {}',
      'lib/dep2/D.sol': 'pragma solidity ^0.8.0; contract Two {}',
    });
    const r = await check(loadProject(root), ['src/Vault.sol']);
    expect(r.problems).toEqual([]);
    expect(r.files).toEqual(['src/Vault.sol']);
  });

  it('come from node_modules above the project too, as in a workspace', async () => {
    const root = project({
      'package.json': '{}',
      'node_modules/@dep/t/IToken.sol': `import "./Base.sol"; ${token}`,
      'node_modules/@dep/t/Base.sol': '',
      'packages/v/hardhat.config.ts': '',
      'packages/v/contracts/Vault.sol': vault('Vault', { imports: 'import {IToken} from "@dep/t/IToken.sol";' }),
    });
    const r = await check(loadProject(`${root}/packages/v`), ['contracts/Vault.sol']);
    expect(r.problems).toEqual([]);
    expect(r.findings.map((f) => `${f.rule} ${f.file}:${f.line}`)).toEqual(['ERC20-UNCHECKED contracts/Vault.sol:15']);
  });

  it('that are missing come with what to do about it', () => {
    const hint = (files: Record<string, string>, path: string, meant = path, from = '') => missingHint(loadProject(project(files)), meant, path, from);
    const modules = '[submodule "x"]\n\tpath = lib/solmate\n\turl = y\n';
    expect(hint({ 'foundry.toml': '', '.gitmodules': modules }, 'solmate/T.sol')).toContain('git submodule update --init --recursive');
    expect(hint({ 'foundry.toml': '', '.gitmodules': modules, 'lib/x/a': '' }, 'other/T.sol')).toContain('Some submodules');
    const pkg = '{"dependencies":{"@oz/c":"1"}}';
    expect(hint({ 'package.json': pkg }, '@oz/c/T.sol')).toContain('Run: npm install');
    expect(hint({ 'package.json': pkg, 'yarn.lock': '' }, '@oz/c/T.sol')).toContain('Run: yarn install');
    expect(hint({ 'package.json': pkg, 'pnpm-lock.yaml': '' }, '@oz/c/T.sol')).toContain('Run: pnpm install');
    expect(hint({ 'package.json': '{}', 'node_modules/a/x': '' }, 'dep/T.sol', 'dep/T.sol', 'node_modules/a/A.sol')).toContain('Run: npm install');
    expect(hint({ 'package.json': 'broken' }, 'dep/T.sol')).toContain('--remap dep/=path/to/it/');
    expect(hint({ 'package.json': '{}' }, './T.sol')).toContain('Upper and lower case');
    expect(hint({ 'foundry.toml': '' }, 'solmate/T.sol')).toContain('forge install');
  });
});
