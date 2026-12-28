import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compile, type CompileResult } from '../src/compile';
import { compileSources } from '../src/compile-core';
import { compileDeployed, deployedOptions, fetchDeployed, ownFiles } from '../src/deployed';
import { audit, RULES, type Finding } from '../src/detectors';
import { asyncInvariantSuite } from '../src/async-invariants';
import { invariantSuite } from '../src/invariants';
import { applyFixes, FIXABLE, suggestFix } from '../src/fixes';
import { highlight, toHtml } from '../src/html';
import { toJson, toMarkdown, toSarif, toText } from '../src/report';
import { solcRelease } from '../src/solc-release';

const FILES = [
  'fixtures/ConfidentialVaultFlawed.sol',
  'fixtures/ConfidentialVaultSafe.sol',
  'fixtures/PlainVaults.sol',
  'fixtures/AsyncVaults.sol',
  'fixtures/ConfidentialVaultHelpersSafe.sol',
  'fixtures/ConfidentialTokenVaults.sol',
  'fixtures/VaultOracles.sol',
  'fixtures/HackedPatterns.sol',
  'fixtures/HackedAcross.sol',
  'fixtures/CheckedElsewhere.sol',
  'fixtures/AuditLessons.sol',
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
    // The library's own tree is left out for speed, but the contracts must have resolved to the real one.
    const imports = result.sources['fixtures/ConfidentialVaultFlawed.sol'].ast.nodes.filter((n: any) => n.nodeType === 'ImportDirective');
    expect(imports.map((n: any) => n.absolutePath)).toContain('@fhevm/solidity/lib/FHE.sol');
    expect(Object.keys(result.sources).some((k) => k.includes('@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol'))).toBe(true);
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
        'FHE-BALANCE-DISCLOSED ConfidentialVaultFlawed.discloseBalance',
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
      .filter((f) => f.rule === '4626-ORACLE' && f.file === 'fixtures/VaultOracles.sol')
      .map(key)
      .sort();
    expect(got).toEqual([
      '4626-ORACLE HandmadeOracleFlawed.exchangeRate',
      '4626-ORACLE HandmadeOracleFlawed.latestRoundData',
      '4626-ORACLE VaultCollateralOracleFlawed.collateralValue',
      '4626-ORACLE VaultCollateralOracleFlawed.price',
    ]);
    expect(findings.filter((f) => f.contract === 'VaultRouter')).toEqual([]);
  });

  it('report the mistakes behind real vault losses, and not their repaired versions', () => {
    const got = findings.filter((f) => f.file === 'fixtures/HackedPatterns.sol').map((f) => `${f.severity} ${key(f)}:${f.line}`);
    expect(got).toEqual([
      'critical 4626-AUTH RwaVaultFlawed.withdraw:22',
      'critical 4626-AUTH RwaVaultFlawed.redeem:28',
      'critical 4626-UNPAID StakingFlawed._deposit:109',
      'critical 4626-UNBURNED OpenDoorsFlawed.emergencyExit:246',
      'critical 4626-UNPAID BranchFlawed._deposit:319',
      'high 4626-NAV Holdings.valueOf:132',
      'high 4626-INVERTED PairFlawed.updateExchangeRate:189',
      'high 4626-SPOT OpenDoorsFlawed.totalAssets:240',
      'high 4626-CALLDATA OpenDoorsFlawed._trade:255',
      'medium 4626-SLIPPAGE OpenDoorsFlawed.harvest:261',
      'medium 4626-SLIPPAGE HarvestFlawed.harvest:359',
      'medium 4626-SLIPPAGE HarvestFlawed.compound:363',
    ]);
  });

  it('follow a value into the contracts it comes from, and see what happens in which order', () => {
    const got = findings.filter((f) => f.file === 'fixtures/HackedAcross.sol');
    expect(got.map((f) => `${f.severity} ${key(f)}:${f.line}`)).toEqual([
      'high 4626-SPOT AskingVaultFlawed.totalAssets:70',
      'high 4626-LATE-BURN EtherVaultFlawed.withdraw:134',
      'high 4626-SIGNED SignedVaultFlawed._hash:251',
      'medium 4626-LATE-YIELD DripBase._drip:170',
    ]);
    // `converter` is only an address: that it is a SpotConverter follows from `new SpotConverter(…)`.
    expect(got[0].path?.map((p) => `${p.contract}.${p.function}:${p.line}`)).toEqual(['CurveStrategy.value:54', 'SpotConverter.toUnderlying:34']);
    expect(got[2].message).toContain('covers Swap.data but not router, amount, from');
  });

  it('know a check in the forms real projects write it, and what only looks like one', () => {
    const got = findings.filter((f) => f.file === 'fixtures/CheckedElsewhere.sol').map((f) => `${key(f)}:${f.line}`);
    expect(got).toEqual([
      '7540-AUTH RequestManagerFlawed.requestRedeem:72',
      '7540-AUTH RequestManagerFlawed.redeem:80',
      '7540-AUTH RequestManagerFlawed.deposit:87',
      '7540-AUTH RequestManagerFlawed.withdraw:95',
      '7540-AUTH RequestManagerFlawed.mint:103',
      'FHE-DECRYPT-UNVERIFIED BatcherFlawed.settleData:191',
      'FHE-HANDLE-AUTH BatcherFlawed.onConfidentialTransferReceived:180',
      'FHE-DECRYPT-HANDLES BatcherFlawed.settle:196',
      'FHE-HANDLE-AUTH BatcherFlawed.discloseAndTake:203',
      'FHE-ALLOW-THIS BatcherFlawed.onConfidentialTransferReceived:182',
      'FHE-ALLOW-THIS BatcherFlawed.onConfidentialTransferReceived:183',
      'FHE-DECRYPT-REPLAY BatcherFlawed.discloseAndTake:206',
    ]);
  });

  it('know what audit reports called a false alarm, and what they said was missing', () => {
    const got = findings.filter((f) => f.file === 'fixtures/AuditLessons.sol');
    expect(got.map((f) => `${f.severity} ${key(f)}:${f.line}`)).toEqual([
      'high 4626-CALLDATA DirectActionFlawed.send:121',
      'high 4626-CALLDATA ProxiedVaultFlawed.send:145',
      'high 4626-ORACLE PodPriceFlawed.price:220',
      'high 4626-ORACLE PodPriceFlawed.syncedPrice:224',
      'high 4626-DONATION SplitVault.totalAssets:255',
      'high REENTRANCY Till._send:303',
      'medium ERC20-UNCHECKED NamedTokensFlawed.take:68',
      'medium ERC20-UNCHECKED NamedTokensFlawed.take:69',
      'medium ERC20-UNCHECKED NamedTokensFlawed.take:70',
      'medium REENTRANCY PaysFirstFlawed.withdraw:313',
      'medium 4626-SLIPPAGE Wrapping._leave:410',
      'medium 4626-SLIPPAGE ZeroMinimumFlawed.withdraw:421',
    ]);
    expect(got.find((f) => f.line === 303)!.message).toContain('claim() pays out before it updates credit');
    expect(got.find((f) => f.line === 410)!.message).toContain('minTokenOut is a fixed 0');
  });

  it('judge a rate by the contract that the chain says is asked for it', () => {
    const nodes = result.sources['fixtures/AuditLessons.sol'].ast.nodes as any[];
    const all = new Map(Object.values(result.sources).flatMap((s) => s.ast.nodes.map((n: any) => [n.id, n])));
    const named = (name: string) => {
      const c = nodes.find((n) => n.name === name);
      return { name, bases: c.linearizedBaseContracts.map((id: number) => all.get(id)), fn: c.nodes.find((n: any) => n.name === 'convertToAssets') };
    };
    const oracle = (name: string) =>
      audit(result, ['fixtures/AuditLessons.sol'], { links: (c) => (c.expression?.memberName === 'convertToAssets' ? [named(name)] : []) })
        .filter((f) => f.rule === '4626-ORACLE')
        .map((f) => f.contract);
    expect(oracle('BookedPodSafe')).toEqual([]);
    expect(oracle('LoosePod')).toEqual(['PodPriceSafe', 'PodPriceFlawed', 'PodPriceFlawed']);
  });

  it.each([
    ['require(wards[msg.sender] == 1);', []],
    ['require(wards[msg.sender] > 0, "ward");', []],
    ['if (wards[msg.sender] != ON) revert();', []],
    ['if (wards[msg.sender] == 0) revert();', []],
    ['require(isKeeper[msg.sender] == true);', []],
    ['require(isKeeper[msg.sender] || msg.sender == boss);', []],
    ['require(!(msg.sender != boss));', []],
    ['require(isBoss());', []],
    ['require(points[msg.sender] > 0);', ['4626-CALLDATA', '7540-AUTH']],
    ['require(wards[msg.sender] >= 0);', ['4626-CALLDATA', '7540-AUTH']],
    ['require(wards[tx.origin] == 1);', ['4626-CALLDATA', '7540-AUTH']],
    ['', ['4626-CALLDATA', '7540-AUTH']],
  ])('judge %s the same in every rule that asks who may call', (gate, rules) => {
    const source = `pragma solidity ^0.8.24;
contract Vault {
  mapping(address => uint256) public wards; mapping(address => uint256) public points; mapping(address => bool) public isKeeper; mapping(address => uint256) public claims;
  address boss; uint256 constant ON = 1;
  constructor() { wards[msg.sender] = 1; boss = msg.sender; }
  function isBoss() internal view returns (bool) { return msg.sender == boss; }
  function totalAssets() external view returns (uint256) { return points[boss]; }
  function deposit(uint256 assets) external { points[msg.sender] += assets; }
  function run(address target, bytes calldata data) external { ${gate} (bool ok, ) = target.call(data); require(ok); }
  function redeem(uint256 shares, address receiver, address controller) external returns (uint256) { ${gate} claims[controller] -= shares; claims[receiver] += shares; return shares; }
}`;
    const r = compileSources(createRequire(import.meta.url)('solc'), { 'V.sol': source }, (path) => ({ error: path }));
    expect(r.errors).toEqual([]);
    expect(
      audit(r, ['V.sol'])
        .map((f) => f.rule)
        .filter((id) => id.endsWith('AUTH') || id.endsWith('CALLDATA'))
        .sort(),
    ).toEqual(rules);
  });

  it('report nothing for the fixed vaults', () => {
    expect(findings.filter((f) => f.contract.endsWith('Safe')).map(key)).toEqual([]);
  });

  it('see guards in modifiers and internal helpers (argument binding included)', () => {
    // Each guard here sits in a modifier or helper; single-function analysis reported 8 false positives on these two contracts.
    expect(findings.filter((f) => ['ConfidentialVaultHelpersSafe', 'AsyncVaultSafe', 'AsyncVaultBase'].includes(f.contract))).toEqual([]);
  });

  it('point at the right lines', () => {
    const at = (rule: string) => findings.find((f) => f.rule === rule && !/CheckedElsewhere|AuditLessons/.test(f.file))!.line;
    expect(at('FHE-DECRYPT-UNVERIFIED')).toBe(65);
    expect(at('REENTRANCY')).toBe(72);
    expect(at('4626-DONATION')).toBe(17);
    expect(findings.filter((f) => f.rule === '7540-AUTH' && f.contract === 'AsyncVaultFlawed').map((f) => f.line)).toEqual([62, 69, 76]);
  });

  it('exercise every rule', () => {
    const fired = new Set(findings.map((f) => f.rule));
    expect(RULES.map((r) => r.id).filter((id) => !fired.has(id))).toEqual([]);
  });

  it('ignore library code', () => {
    expect(findings.every((f) => f.file.startsWith('fixtures/'))).toBe(true);
  });
});

describe('real code', () => {
  const solc = createRequire(import.meta.url)('solc');
  const none = (path: string) => ({ error: path });
  const vault = (pragma: string, before = '', on = '') => `pragma solidity ${pragma};
interface IERC20 { function balanceOf(address) external view returns (uint256); function transfer(address, uint256) external returns (bool); }
contract V {
    IERC20 token;
    ${before}
    function pay(address to, uint256 n) external {${on}
        token.transfer(to, n);
    }
}`;
  const run = (source: string) => {
    const r = compileSources(solc, { 'V.sol': source }, none);
    expect(r.errors).toEqual([]);
    return { r, found: audit(r, ['V.sol']).map((f) => `${f.rule}:${f.line}`) };
  };

  it('is read whatever compiler version it pins', () => {
    for (const pragma of ['0.8.24', '=0.8.4', '>=0.8.0 <0.8.20', '0.7.6']) {
      const { r, found } = run(vault(pragma));
      expect(found).toEqual(['ERC20-UNCHECKED:7']);
      expect(r.relaxed).toEqual(['V.sol']);
    }
    expect(run(vault('^0.8.24')).r.relaxed).toEqual([]);
  });

  it('keeps its line numbers and names when comments are not in ASCII', () => {
    const accents = '// Müller’s vault — “Tresor” 🏦\n    // 金库';
    const { r, found } = run(vault('0.8.24', accents));
    expect(found).toEqual(['ERC20-UNCHECKED:8']);
    expect(audit(r, ['V.sol'])[0].message).toBe('Return value of token.transfer(…) is ignored.');
  });

  it('can explain a finding away on the line, with a reason', () => {
    expect(run(vault('0.8.24', '', '\n        // vaultlint-ignore ERC20-UNCHECKED: this token reverts')).found).toEqual([]);
    expect(run(vault('0.8.24', '', '\n        // vaultlint-ignore ERC20-UNCHECKED')).found).toEqual(['ERC20-UNCHECKED:8']);
    expect(run(vault('0.8.24', '', '\n        // vaultlint-ignore REENTRANCY: not this one')).found).toEqual(['ERC20-UNCHECKED:8']);
  });
});

describe('deployed contracts', () => {
  const PROXY = `0x${'1'.repeat(40)}`;
  const VAULT = `0x${'2'.repeat(40)}`;
  const answer = (name: string, sources: Record<string, string>, implementation?: string, language = 'Solidity') => ({
    sources: Object.fromEntries(Object.entries(sources).map(([p, content]) => [p, { content }])),
    compilation: { language, compilerVersion: '0.8.24+commit.e11b9ed9', fullyQualifiedName: name, compilerSettings: { remappings: ['@lib/=lib/thing/'] } },
    proxyResolution: { isProxy: !!implementation, implementations: implementation ? [{ address: implementation }] : [] },
  });
  const sourcify = (known: Record<string, unknown>) => {
    const asked: string[] = [];
    const get = (async (url: string) => {
      asked.push(url);
      const found = known[/0x[0-9a-fA-F]{40}/.exec(url)![0]];
      return { ok: !!found, status: found ? 200 : 404, json: async () => found };
    }) as unknown as typeof fetch;
    return { asked, get };
  };
  const source = {
    'src/V.sol':
      'pragma solidity 0.8.24;\nimport {IERC20} from "@lib/IERC20.sol";\ncontract V { IERC20 t; function pay() external { t.transfer(msg.sender, 1); } }',
    'lib/thing/IERC20.sol': 'pragma solidity 0.8.24;\ninterface IERC20 { function transfer(address, uint256) external returns (bool); }',
  };

  it('are followed through a proxy and audited without the libraries they came with', async () => {
    const { asked, get } = sourcify({ [PROXY]: answer('Proxy.sol:Proxy', { 'Proxy.sol': '' }, VAULT), [VAULT]: answer('src/V.sol:V', source) });
    const d = await fetchDeployed(PROXY, 8453, get);
    expect(asked.map((u) => u.split('?')[0])).toEqual([PROXY, VAULT].map((a) => `https://sourcify.dev/server/v2/contract/8453/${a}`));
    expect(d).toMatchObject({ address: VAULT, proxy: PROXY, name: 'src/V.sol:V' });
    expect(ownFiles(d)).toEqual(['src/V.sol']);
    const r = compileDeployed(createRequire(import.meta.url)('solc'), d);
    expect(r.errors).toEqual([]);
    expect(audit(r, ownFiles(d), deployedOptions(d)).map((f) => `${f.rule}:${f.line}`)).toEqual(['ERC20-UNCHECKED:3']);
  });

  it('say plainly what is wrong with an address', async () => {
    await expect(fetchDeployed('0x12', 1, sourcify({}).get)).rejects.toThrow('not an address');
    await expect(fetchDeployed(VAULT, 1, sourcify({}).get)).rejects.toThrow('no verified source on Sourcify');
    await expect(fetchDeployed(PROXY, 1, sourcify({ [PROXY]: answer('P.sol:P', {}, VAULT) }).get)).rejects.toThrow('is a proxy, and its implementation');
    await expect(fetchDeployed(VAULT, 1, sourcify({ [VAULT]: answer('v.vy:v', {}, undefined, 'Vyper') }).get)).rejects.toThrow('written in Vyper');
  });

  it('wait when Sourcify is busy, and say so when it stays that way', async () => {
    const say = (...codes: number[]) => {
      const get = (async () => {
        const status = codes.shift()!;
        return { ok: status === 200, status, json: async () => answer('V.sol:V', { 'V.sol': '' }) };
      }) as unknown as typeof fetch;
      return fetchDeployed(VAULT, 1, get);
    };
    expect((await say(429, 200)).name).toBe('V.sol:V');
    await expect(say(503)).rejects.toThrow('busy (it answered 503)');
    await expect(say(400)).rejects.toThrow('does not accept');
  });

  it('leave out library contracts in a flattened file', async () => {
    const d = await fetchDeployed(VAULT, 1, sourcify({ [VAULT]: answer('V.sol:V', { 'V.sol': 'contract V {}' }) }).get);
    const { skip } = deployedOptions(d);
    expect(['ERC20', 'Ownable', 'ReentrancyGuard', 'V', 'Strategy'].map((n) => skip!(n))).toEqual([true, true, true, false, false]);
  });
});

describe('older compilers', () => {
  const dir = 'tests/.generated/solc';
  const real = readFileSync(createRequire(import.meta.url).resolve('solc/soljson.js'));
  const sha = (b: Buffer) => `0x${createHash('sha256').update(b).digest('hex')}`;
  const serve = (sha256: string) => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url.split('/bin/')[1]);
      const list = JSON.stringify({ builds: [{ path: 'soljson-v0.8.99.js', longVersion: '0.8.99+commit.test', sha256 }] });
      return new Response(url.endsWith('list.json') ? list : new Uint8Array(real));
    });
    return asked;
  };
  beforeEach(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => vi.unstubAllGlobals());

  it('are downloaded once, and run only when they match their published hash', async () => {
    const asked = serve(sha(real));
    const solc = await solcRelease('0.8.99+commit.test', dir);
    expect(compileSources(solc, { 'A.sol': 'contract A {}' }, () => ({ error: 'none' })).errors).toEqual([]);
    await solcRelease('0.8.99+commit.test', dir);
    expect(asked).toEqual(['list.json', 'soljson-v0.8.99.js']);
  });

  it('are fetched again when the copy on disk was changed, or only half written', async () => {
    const asked = serve(sha(real));
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/list.json`, '{ "builds": [{ "pa');
    writeFileSync(`${dir}/soljson-v0.8.99.cjs`, 'module.exports = 1');
    const solc = await solcRelease('0.8.99+commit.test', dir);
    expect(compileSources(solc, { 'A.sol': 'contract A {}' }, () => ({ error: 'none' })).errors).toEqual([]);
    expect(asked).toEqual(['list.json', 'soljson-v0.8.99.js']);
    expect(sha(readFileSync(`${dir}/soljson-v0.8.99.cjs`))).toBe(sha(real));
    expect(readdirSync(dir).sort()).toEqual(['list.json', 'soljson-v0.8.99.cjs']);
  });

  it('still run when there is nowhere to keep them', async () => {
    serve(sha(real));
    mkdirSync('tests/.generated', { recursive: true });
    writeFileSync('tests/.generated/a-file', '');
    const solc = await solcRelease('0.8.99+commit.test', 'tests/.generated/a-file/solc');
    expect(compileSources(solc, { 'A.sol': 'contract A {}' }, () => ({ error: 'none' })).errors).toEqual([]);
  });

  it('are refused when the download is not what was published, or was never published', async () => {
    serve(sha(Buffer.from('something else')));
    await expect(solcRelease('0.8.99+commit.test', dir)).rejects.toThrow('does not match its published SHA-256');
    expect(existsSync(`${dir}/soljson-v0.8.99.cjs`)).toBe(false);
    await expect(solcRelease('0.4.0+commit.nope', dir)).rejects.toThrow('no official Solidity build');
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    await expect(solcRelease('0.4.1+commit.nope', dir)).rejects.toThrow('Could not download');
  });
});

describe('text and JSON reports', () => {
  it('name the place, the reason, the fix and the totals', () => {
    const some = findings.filter((f) => f.rule === '4626-AUTH');
    const text = toText([{ ...some[0], fix: { description: 'Ask who is calling', edits: [] } } as Finding, some[1]]);
    expect(text).toContain('CRITICAL 4626-AUTH\n         fixtures/HackedPatterns.sol:22  RwaVaultFlawed.withdraw\n');
    expect(text).toContain('fix: Ask who is calling');
    expect(text.trimEnd().endsWith('2 findings (2 critical, 0 high, 0 medium, 0 low)')).toBe(true);
    expect(toText([])).toBe('No findings.\n');
    expect(JSON.parse(toJson(some)).findings).toHaveLength(2);
  });
});

describe('fhEVM library calls', () => {
  const solc = createRequire(import.meta.url)('solc');
  const readImport = (path: string) => {
    const file = `node_modules/${path}`;
    return existsSync(file) ? { contents: readFileSync(file, 'utf8') } : { error: `missing ${path}` };
  };
  const both = (source: string) =>
    [true, false].map((everything) => {
      const r = compileSources(solc, { 'V.sol': source }, readImport, { everything });
      expect(r.errors).toEqual([]);
      return audit(r, ['V.sol']);
    });
  const vault = (body: string) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {FHE as F, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
contract V {
  using F for *;
  mapping(address => euint64) shares;
${body}
}`;

  it('are recognised without loading the syntax trees of the fhEVM library', () => {
    const r = compileSources(solc, { 'V.sol': readFileSync('fixtures/ConfidentialVaultFlawed.sol', 'utf8') }, readImport);
    expect(Object.keys(r.sources).some((p) => p.endsWith('/FHE.sol'))).toBe(false);
    for (const file of FILES) {
      const [reference, quick] = both(readFileSync(file, 'utf8'));
      expect(quick).toEqual(reference);
    }
  });

  it('are understood when attached to the value (using FHE for …) or imported under another name', () => {
    const [flawed, quick] = both(
      vault(`  function send(address to, euint64 amount) external {
    shares[msg.sender] = shares[msg.sender].sub(amount);
    shares[to] = shares[to].add(amount);
    shares[to].allowThis();
  }
  function share(address holder, address viewer) external {
    shares[holder].allow(viewer);
  }`),
    );
    expect(quick).toEqual(flawed);
    expect(flawed.map((f) => `${f.rule} ${f.line}`).sort()).toEqual([
      'FHE-ACL-GRANT 13',
      'FHE-ALLOW-THIS 8',
      'FHE-HANDLE-AUTH 7',
      'FHE-OVERFLOW 9',
      'FHE-UNDERFLOW 8',
    ]);
    expect(flawed.find((f) => f.rule === 'FHE-UNDERFLOW')?.message).toContain('FHE.sub(shares[msg.sender], amount)');

    const [safe] = both(
      vault(`  function send(address to, euint64 amount) external {
    require(amount.isSenderAllowed());
    ebool ok = amount.le(shares[msg.sender]);
    euint64 moved = ok.select(amount, F.asEuint64(0));
    shares[msg.sender] = shares[msg.sender].sub(moved);
    shares[msg.sender].allowThis();
    shares[to] = shares[to].add(moved);
    shares[to].allowThis();
  }`),
    );
    expect(safe).toEqual([]);
  });

  it('flag a per-account balance made publicly decryptable, but not an aggregate or a settled amount', () => {
    const [ref, quick] = both(
      vault(`  euint64 total;
  function leak(address holder) external {
    F.makePubliclyDecryptable(shares[holder]);
  }
  function publishTotal() external {
    F.makePubliclyDecryptable(total);
  }
  function settle() external {
    euint64 due = shares[msg.sender].add(F.asEuint64(0));
    F.makePubliclyDecryptable(due);
  }`),
    );
    expect(quick).toEqual(ref);
    const disclosed = ref.filter((f) => f.rule === 'FHE-BALANCE-DISCLOSED');
    expect(disclosed.map((f) => f.function)).toEqual(['leak']);
    expect(disclosed[0].message).toContain('shares[holder]');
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

describe('suggested fixes', () => {
  const sourceOf = (f: Finding) => readFileSync(f.file, 'utf8');

  it('are offered for the mechanical rules only', () => {
    const fixed = findings.filter((f) => suggestFix(f, sourceOf(f)));
    expect(new Set(fixed.map((f) => f.rule))).toEqual(new Set(FIXABLE));
    for (const f of findings) if (!(FIXABLE as readonly string[]).includes(f.rule)) expect(suggestFix(f, sourceOf(f))).toBeUndefined();
  });

  it('are withheld when the code does not have the expected shape', () => {
    const base = { severity: 'medium', title: '', file: 'x.sol', contract: 'C' } as const;
    const fix = (rule: string, message: string, line: number, src: string) => suggestFix({ ...base, rule, message, line }, src);
    // Rounding mode not on the reported line.
    expect(fix('4626-ROUNDING', 'previewWithdraw uses Math.Rounding.Floor; EIP-4626 requires rounding up here.', 1, 'return x;')).toBeUndefined();
    // Assignment split over several lines: no safe place to insert.
    expect(fix('FHE-ALLOW-THIS', '"total" is assigned a new ciphertext without FHE.allowThis(total).', 1, 'total = FHE.add(\n  total, a);')).toBeUndefined();
    // No isOperator mapping to check against.
    expect(fix('7540-AUTH', 'redeem acts for "owner" without checking', 1, 'function redeem(address owner) external {\n  x();\n}')).toBeUndefined();
    // Not a contract header.
    expect(fix('4626-OFFSET', 'C inherits ERC4626 without overriding _decimalsOffset().', 1, 'function f() {')).toBeUndefined();
    // No body opens near the reported line.
    expect(fix('FHE-HANDLE-AUTH', 'Parameter "a" (euint64) is used without FHE.isSenderAllowed(a).', 1, 'function f(euint64 a) external;')).toBeUndefined();
    // Rules without mechanical fixes, and lines past the end of the file.
    expect(fix('REENTRANCY', 'Value is sent before state is updated.', 1, 'x();')).toBeUndefined();
    expect(fix('4626-ROUNDING', 'uses Math.Rounding.Floor; EIP-4626 requires rounding up here.', 9, 'x')).toBeUndefined();
    // The rounding fix goes the other way too.
    expect(
      fix('4626-ROUNDING', 'previewDeposit uses Math.Rounding.Ceil; EIP-4626 requires rounding down here.', 1, 'return f(a, Math.Rounding.Ceil);')?.edits[0]
        .insert,
    ).toEqual(['return f(a, Math.Rounding.Floor);']);
  });

  it('apply bottom-up and keep the file line endings', () => {
    const src = 'a\r\nb\r\nc\r\n';
    const out = applyFixes(src, [
      { description: '', edits: [{ line: 2, remove: 1, insert: ['B'] }] },
      { description: '', edits: [{ line: 1, remove: 0, insert: ['top'] }] },
      { description: '', edits: [{ line: 2, remove: 1, insert: ['B'] }] }, // duplicate
    ]);
    expect(out).toEqual({ source: 'top\r\na\r\nB\r\nc\r\n', applied: 2 });
  });

  it('appear in SARIF as replacements and in the HTML report as a diff', () => {
    const withFixes = findings.map((f) => ({ ...f, fix: suggestFix(f, sourceOf(f)) }));
    const sarif = JSON.parse(toSarif(withFixes));
    const fixed = sarif.runs[0].results.filter((r: any) => r.fixes);
    expect(fixed.length).toBe(withFixes.filter((f) => f.fix).length);
    for (const r of fixed) {
      const rep = r.fixes[0].artifactChanges[0].replacements[0];
      expect(rep.deletedRegion.startLine).toBeGreaterThan(0);
      expect(rep.insertedContent.text.endsWith('\n')).toBe(true);
    }
    const page = toHtml({ findings: withFixes, files: FILES, sources: Object.fromEntries(FILES.map((f) => [f, readFileSync(f, 'utf8')])), compiler: 'c' });
    expect(page.match(/class="fix"/g)).toHaveLength(fixed.length);
  });

  it('remove their findings when applied with --fix, and the code still compiles', () => {
    const dir = 'tests/.generated/fix';
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const files = ['PlainVaults.sol', 'AsyncVaults.sol', 'ConfidentialVaultFlawed.sol'].map((f) => {
      writeFileSync(`${dir}/${f}`, readFileSync(`fixtures/${f}`, 'utf8'));
      return `${dir}/${f}`;
    });
    const key = (f: Finding) => `${f.rule} ${f.contract}.${f.function ?? ''}`;
    const json = (...extra: string[]) => {
      const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'audit', ...files, '--format', 'json', '--fail-on', 'none', ...extra], {
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      return JSON.parse(r.stdout).findings as Finding[];
    };
    const before = json();
    const after = json('--fix');
    const fixedKeys = before.filter((f) => f.fix).map(key);
    expect(fixedKeys.length).toBe(7);
    expect(after.filter((f) => fixedKeys.includes(key(f)))).toEqual([]);
    expect(after.map(key).sort()).toEqual(
      before
        // Virtual shares, the fix for 4626-OFFSET, settle the donation attack as well.
        .filter((f) => !f.fix && f.rule !== '4626-DONATION')
        .map(key)
        .sort(),
    );
    expect(readFileSync(`${dir}/PlainVaults.sol`, 'utf8')).toContain('Math.Rounding.Ceil');
  }, 180_000);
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
    expect(JSON.parse(flawed.stdout).findings.length).toBe(13);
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
