import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { compile, type CompileResult } from '../src/compile';
import { audit, RULES, type Finding } from '../src/detectors';
import { asyncInvariantSuite } from '../src/async-invariants';
import { invariantSuite } from '../src/invariants';
import { highlight, toHtml } from '../src/html';
import { toMarkdown, toSarif } from '../src/report';

const FILES = [
  'fixtures/ConfidentialVaultFlawed.sol',
  'fixtures/ConfidentialVaultSafe.sol',
  'fixtures/PlainVaults.sol',
  'fixtures/AsyncVaults.sol',
  'fixtures/ConfidentialVaultHelpersSafe.sol',
  'fixtures/ConfidentialTokenVaults.sol',
  'fixtures/VaultOracles.sol',
];
let result: CompileResult;
let findings: Finding[];

beforeAll(() => {
  result = compile(FILES);
  findings = audit(result, FILES);
}, 120_000);

const key = (f: Finding) => `${f.rule} ${f.contract}.${f.function ?? ''}`;

describe('fixtures', () => {
  it('compile against the real fhEVM and OpenZeppelin libraries', () => {
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.sources).some((k) => k.includes('@fhevm/solidity/lib/FHE.sol'))).toBe(true);
  });
});

describe('detectors', () => {
  it('report exactly the planted flaws in the flawed confidential vault', () => {
    const got = findings
      .filter((f) => f.contract === 'ConfidentialVaultFlawed')
      .map(key)
      .sort();
    expect(got).toEqual(
      [
        'ERC20-UNCHECKED ConfidentialVaultFlawed.deposit',
        'FHE-ACL-GRANT ConfidentialVaultFlawed.grantView',
        'FHE-ALLOW-THIS ConfidentialVaultFlawed.deposit',
        'FHE-DECRYPT-HANDLES ConfidentialVaultFlawed.finalizeWithdraw',
        'FHE-DECRYPT-REPLAY ConfidentialVaultFlawed.finalizeWithdraw',
        'FHE-DECRYPT-UNVERIFIED ConfidentialVaultFlawed.finalizeUnverified',
        'FHE-HANDLE-AUTH ConfidentialVaultFlawed.transferShares',
        'FHE-OVERFLOW ConfidentialVaultFlawed.deposit',
        'FHE-OVERFLOW ConfidentialVaultFlawed.deposit',
        'FHE-OVERFLOW ConfidentialVaultFlawed.transferShares',
        'FHE-UNDERFLOW ConfidentialVaultFlawed.transferShares',
        'REENTRANCY ConfidentialVaultFlawed.claim',
      ].sort(),
    );
  });

  it('report the ERC-4626 flaws in the flawed plain vault', () => {
    const got = findings
      .filter((f) => f.contract === 'PlainVaultFlawed')
      .map(key)
      .sort();
    expect(got).toEqual(['4626-DONATION PlainVaultFlawed.totalAssets', '4626-OFFSET PlainVaultFlawed.', '4626-ROUNDING PlainVaultFlawed.previewWithdraw']);
  });

  it('report the ERC-7540 flaws in the flawed async vault', () => {
    const got = findings
      .filter((f) => f.contract === 'AsyncVaultFlawed')
      .map(key)
      .sort();
    expect(got).toEqual([
      '7540-AUTH AsyncVaultFlawed.redeem',
      '7540-AUTH AsyncVaultFlawed.requestDeposit',
      '7540-AUTH AsyncVaultFlawed.requestRedeem',
      '7540-PREVIEW AsyncVaultFlawed.previewRedeem',
    ]);
  });

  it('report ERC-7984 transfers whose result is not what gets credited', () => {
    const got = findings
      .filter((f) => f.contract === 'ConfidentialTokenVaultFlawed')
      .map(key)
      .sort();
    expect(got).toEqual([
      '7984-SILENT ConfidentialTokenVaultFlawed.deposit',
      '7984-SILENT ConfidentialTokenVaultFlawed.depositFor',
      'FHE-OVERFLOW ConfidentialTokenVaultFlawed.depositFor',
    ]);
  });

  it('report ERC-4626 exchange rates used as prices, but not bounded rates or slippage checks', () => {
    const got = findings
      .filter((f) => f.rule === '4626-ORACLE')
      .map(key)
      .sort();
    expect(got).toEqual(['4626-ORACLE VaultCollateralOracleFlawed.collateralValue', '4626-ORACLE VaultCollateralOracleFlawed.price']);
    expect(findings.filter((f) => f.contract === 'VaultRouter')).toEqual([]);
  });

  it('report nothing for the fixed vaults', () => {
    expect(findings.filter((f) => f.contract.endsWith('Safe')).map(key)).toEqual([]);
  });

  it('see guards in modifiers and internal helpers (argument binding included)', () => {
    // Each guard here sits in a modifier or helper; single-function analysis reported 8 false positives on these two contracts.
    expect(findings.filter((f) => ['ConfidentialVaultHelpersSafe', 'AsyncVaultSafe', 'AsyncVaultBase'].includes(f.contract))).toEqual([]);
  });

  it('point at the right lines', () => {
    const at = (rule: string) => findings.find((f) => f.rule === rule)!.line;
    expect(at('FHE-DECRYPT-UNVERIFIED')).toBe(65);
    expect(at('REENTRANCY')).toBe(72);
    expect(at('4626-DONATION')).toBe(17);
    expect(findings.filter((f) => f.rule === '7540-AUTH').map((f) => f.line)).toEqual([62, 69, 76]);
  });

  it('exercise every rule', () => {
    const fired = new Set(findings.map((f) => f.rule));
    expect(RULES.map((r) => r.id).filter((id) => !fired.has(id))).toEqual([]);
  });

  it('ignore library code', () => {
    expect(findings.every((f) => f.file.startsWith('fixtures/'))).toBe(true);
  });
});

describe('SARIF output', () => {
  it('is well-formed SARIF 2.1.0', () => {
    const sarif = JSON.parse(toSarif(findings));
    expect(sarif.version).toBe('2.1.0');
    const run = sarif.runs[0];
    expect(run.results).toHaveLength(findings.length);
    const ruleIds = new Set(run.tool.driver.rules.map((r: any) => r.id));
    for (const r of run.results) {
      expect(ruleIds.has(r.ruleId)).toBe(true);
      expect(['error', 'warning', 'note']).toContain(r.level);
      expect(r.locations[0].physicalLocation.region.startLine).toBeGreaterThan(0);
    }
  });
});

describe('Markdown summary', () => {
  it('has one table row per finding and keeps paths readable in code spans', () => {
    const page = toMarkdown(findings, FILES);
    expect(page).toContain(`### vaultlint: ${findings.length} findings`);
    expect(page.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Severity'))).toHaveLength(findings.length);
    expect(page).toContain('`fixtures/PlainVaults.sol:17`');
    const tricky = toMarkdown([{ ...findings[0], message: 'a | b *c* _d_', file: 'my_vault.sol' }], ['my_vault.sol']);
    expect(tricky).toContain('`my_vault.sol:');
    expect(tricky).toContain('a \\| b \\*c\\* \\_d\\_');
    expect(toMarkdown([], ['a.sol'])).toContain('no findings');
  });
});

describe('HTML report', () => {
  const sources = Object.fromEntries(FILES.map((f) => [f, readFileSync(f, 'utf8')]));
  const html = () => toHtml({ findings, files: FILES, sources, compiler: '0.8.37', version: '9.9.9', generatedAt: '2026-12-11T12:00:00Z' });

  it('shows every finding with its rule, location and highlighted line', () => {
    const page = html();
    expect(page.match(/<article class="finding"/g)).toHaveLength(findings.length);
    for (const f of findings) expect(page).toContain(`${f.file}:${f.line}`);
    expect(page.match(/<div class="ln hit">/g)).toHaveLength(findings.length);
    expect(page).toContain(`${findings.length} issues to review`);
    expect(page).toContain('vaultlint 9.9.9');
    expect(page).toContain('11 Dec 2026');
  });

  it('counts by severity and lists rules that fired before rules that passed', () => {
    const page = html();
    for (const sev of ['critical', 'high', 'medium', 'low'] as const) {
      const n = findings.filter((f) => f.severity === sev).length;
      expect(page).toContain(`<b>${n}</b><span>${sev}</span>`);
    }
    const rows = [...page.matchAll(/<li class="(hit|pass)">/g)].map((m) => m[1]);
    expect(rows).toHaveLength(RULES.length);
    expect(rows.indexOf('pass') === -1 || rows.lastIndexOf('hit') < rows.indexOf('pass')).toBe(true);
  });

  it('escapes everything that comes from the code or the findings', () => {
    const evil: Finding = { ...findings[0], message: '<img src=x onerror=alert(1)>', contract: '<b>C</b>', file: 'x.sol', line: 1 };
    const page = toHtml({ findings: [evil], files: ['x.sol'], sources: { 'x.sol': '// </script><script>alert(2)</script>\ncontract C {}' }, compiler: 'c' });
    expect(page).not.toContain('<img src=x');
    expect(page).not.toContain('<script>alert(2)');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(page.match(/<script>/g)).toHaveLength(1); // only the report's own filter script
  });

  it('highlights Solidity without changing the text', () => {
    const line = 'function f(euint64 a) external { uint256 x = 0x1F; FHE.sub(a, b); } // done "q"';
    const out = highlight(line);
    expect(out.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"')).toBe(line);
    expect(out).toContain('<span class="k">function</span>');
    expect(out).toContain('<span class="t">euint64</span>');
    expect(out).toContain('<span class="f">FHE</span>');
    expect(out).toContain('<span class="c">// done &quot;q&quot;</span>');
  });

  it('says so when nothing was found', () => {
    const page = toHtml({ findings: [], files: ['a.sol'], sources: {}, compiler: 'c' });
    expect(page).toContain('<h1>No findings</h1>');
    expect(page).not.toContain('class="finding"');
  });
});

describe('invariant suite generator', () => {
  it.each(['PlainVaultSafe', 'PlainVaultFlawed'])(
    'produces a Foundry test that compiles for %s',
    (vault) => {
      mkdirSync('tests/.generated', { recursive: true });
      const path = `tests/.generated/${vault}.t.sol`;
      writeFileSync(path, invariantSuite({ vault, importPath: '../../fixtures/PlainVaults.sol' }));
      const r = compile([path], { remappings: { 'forge-std/': 'node_modules/forge-std/src/' } });
      expect(r.errors).toEqual([]);
      rmSync(path);
    },
    120_000,
  );

  it.each(['AsyncVaultSafe', 'AsyncVaultFlawed'])(
    'produces an ERC-7540 suite that compiles for %s',
    (vault) => {
      mkdirSync('tests/.generated', { recursive: true });
      const path = `tests/.generated/${vault}Async.t.sol`;
      writeFileSync(path, asyncSuite(vault, '../../fixtures/AsyncVaults.sol'));
      const r = compile([path], { remappings: { 'forge-std/': 'node_modules/forge-std/src/' } });
      expect(r.errors).toEqual([]);
      rmSync(path);
    },
    120_000,
  );

  it('rejects names that are not identifiers', () => {
    expect(() => invariantSuite({ vault: 'Bad Name', importPath: 'x' })).toThrow();
  });
});

describe('CLI', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { encoding: 'utf8' });

  it('fails the build on high-severity findings and passes clean contracts', () => {
    const flawed = run('audit', 'fixtures/ConfidentialVaultFlawed.sol', '--format', 'json');
    expect(flawed.status).toBe(1);
    expect(JSON.parse(flawed.stdout).findings.length).toBe(12);
    const safe = run('audit', 'fixtures/ConfidentialVaultSafe.sol');
    expect(safe.status).toBe(0);
    expect(safe.stdout).toContain('No findings');
  }, 120_000);

  it('writes a self-contained HTML report', () => {
    const out = 'tests/.generated/report.html';
    mkdirSync('tests/.generated', { recursive: true });
    const r = run('audit', 'fixtures/PlainVaults.sol', '--format', 'html', '--out', out);
    expect(r.status).toBe(1);
    const page = readFileSync(out, 'utf8');
    expect(page.startsWith('<!doctype html>')).toBe(true);
    expect(page).not.toMatch(/<(script|link)[^>]+(src|href)=["']?https?:/);
    expect(page).toContain('4626-DONATION');
  }, 120_000);

  it('lists the rules', () => {
    expect(execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'rules'], { encoding: 'utf8' })).toContain('FHE-DECRYPT-REPLAY');
  });
});

const asyncSuite = (vault: string, importPath: string) =>
  asyncInvariantSuite({ vault, importPath, deploy: `new ${vault}(asset_, address(this))`, fulfill: 'v.fulfillRedeem(controller, assets);' });

// Runs the generated suites with Foundry (when installed) to check they
// separate the flawed vault from the safe one, not just that they compile.
const FORGE = ['.tools/foundry/forge.exe', '.tools/foundry/forge'].find((p) => existsSync(p));
describe.runIf(!!FORGE)('generated suites under forge', () => {
  it('fail on the flawed vault and pass on the safe one', () => {
    for (const vault of ['PlainVaultFlawed', 'PlainVaultSafe']) {
      mkdirSync('forge-test', { recursive: true });
      writeFileSync(`forge-test/${vault}.properties.t.sol`, invariantSuite({ vault, importPath: '../fixtures/PlainVaults.sol' }));
    }
    for (const vault of ['AsyncVaultFlawed', 'AsyncVaultSafe'])
      writeFileSync(`forge-test/${vault}.async.t.sol`, asyncSuite(vault, '../fixtures/AsyncVaults.sol'));
    const res = spawnSync(FORGE!, ['test', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const json = JSON.parse(res.stdout.slice(res.stdout.indexOf('{')));
    const failures = (contract: string) =>
      Object.entries(json)
        .filter(([k]) => k.endsWith(`:${contract}PropertiesTest`))
        .flatMap(([, v]: [string, any]) =>
          Object.entries(v.test_results)
            .filter(([, t]: [string, any]) => t.status !== 'Success')
            .map(([name]) => name.split('(')[0]),
        )
        .sort();
    expect(failures('PlainVaultFlawed')).toEqual(['testFuzz_withdrawRoundsAgainstUser', 'test_inflationAttackBoundsVictimLoss']);
    expect(failures('PlainVaultSafe')).toEqual([]);
    const asyncFailures = (contract: string) =>
      Object.entries(json)
        .filter(([k]) => k.endsWith(`:${contract}AsyncPropertiesTest`))
        .flatMap(([, v]: [string, any]) =>
          Object.entries(v.test_results)
            .filter(([, t]: [string, any]) => t.status !== 'Success')
            .map(([name]) => name.split('(')[0]),
        )
        .sort();
    expect(asyncFailures('AsyncVaultFlawed')).toEqual([
      'testFuzz_operatorApprovalIsPerController',
      'testFuzz_strangerCannotClaim',
      'testFuzz_strangerCannotRequestForOwner',
      'test_previewRedeemReverts',
    ]);
    expect(asyncFailures('AsyncVaultSafe')).toEqual([]);
  }, 600_000);
});
