// Following contracts and reading settings, against a chain and a Sourcify that live in this file.
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { walk, type Node } from '../src/ast';
import { asAddress, connect, word } from '../src/chain';
import { compileSources } from '../src/compile-core';
import type { Deployed } from '../src/deployed';
import { evaluate, evaluateCall, selectorOf } from '../src/evaluate';
import { keccak, keccakWords, selector, words } from '../src/keccak';
import { layoutOf } from '../src/layout';
import { auditLive, contractsText, fetchLive } from '../src/live';
import { effective, expand } from '../src/scope';
import { settingsText, type Reading } from '../src/settings';

const solc = createRequire(import.meta.url)('solc');
const at = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const pad = (v: bigint | number | string) => words(BigInt(v));
const IMPLEMENTATION = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbcn;
const ADMIN = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103n;

interface Account {
  /** Every contract has code unless it says otherwise. */
  code?: string;
  slots?: Record<string, bigint>;
  /** "asset()" or a whole call as hexadecimal, and the words of the answer. */
  calls?: Record<string, Array<bigint | number | string>>;
  source?: { name: string; content: string };
}
type World = Record<string, Account>;
const TIME = 1_800_000_000;

/** Answers like a public endpoint and like Sourcify. Everything asked is written down. */
function internet(world: World, { head = 1000, slotsAt }: { head?: number; slotsAt?: (of: string, slot: bigint, block: number) => bigint | undefined } = {}) {
  const asked: string[] = [];
  const answer = (method: string, params: any[]): string | object | null => {
    if (method === 'eth_blockNumber') return `0x${head.toString(16)}`;
    if (method === 'eth_getBlockByNumber') return Number(params[0]) > head ? null : { timestamp: `0x${TIME.toString(16)}`, miner: at(1) };
    const account = world[(params[0].to ?? params[0]).toLowerCase()];
    if (method === 'eth_getCode') return account ? (account.code ?? '0x6080604052') : '0x';
    if (method === 'eth_getStorageAt') {
      const slot = BigInt(params[1]);
      return `0x${pad(slotsAt?.(params[0].toLowerCase(), slot, Number(params[2])) ?? account?.slots?.[String(slot)] ?? 0n)}`;
    }
    const { data } = params[0] as { data: string };
    for (const [name, out] of Object.entries(account?.calls ?? {}))
      if (data === (name.startsWith('0x') ? name : selector(name)) || (name.includes('(address)') && data.startsWith(selector(name))))
        return `0x${out.map(pad).join('')}`;
    throw new Error('execution reverted');
  };
  const get = (async (url: string, init?: { body: string }) => {
    if (url.startsWith('https://sourcify.dev/')) {
      const [, id] = /contract\/\d+\/(0x[0-9a-fA-F]{40})/.exec(url)!;
      asked.push(`source ${id.toLowerCase()}`);
      const found = world[id.toLowerCase()]?.source;
      return {
        ok: !!found,
        status: found ? 200 : 404,
        json: async () => ({
          sources: { [`src/${found!.name}.sol`]: { content: found!.content } },
          compilation: { language: 'Solidity', compilerVersion: '0.8.24+commit.e11b9ed9', fullyQualifiedName: `src/${found!.name}.sol:${found!.name}` },
        }),
      };
    }
    const batch = JSON.parse(init!.body) as Array<{ id: number; method: string; params: any[] }>;
    asked.push(`${url} ${batch.length}`);
    return {
      status: 200,
      json: async () =>
        batch.map(({ id, method, params }) => {
          try {
            return { id, result: answer(method, params) };
          } catch (e) {
            return { id, error: { code: 3, message: (e as Error).message } };
          }
        }),
    };
  }) as unknown as typeof fetch;
  return { asked, get };
}

describe('the hash Ethereum uses', () => {
  it('gives the published values', () => {
    expect(keccak(new Uint8Array()).toString(16)).toBe('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
    // Longer than one round of the sponge.
    expect(keccak(new Uint8Array(200).fill(0xa3)).toString(16)).toBe('3a57666b048777f2c953dc4456f45a2588e1cb6f2da760122d530ac2ce607d4a');
    expect(selector('transfer(address,uint256)')).toBe('0xa9059cbb');
    // keccak256(abi.encode(0)), where the first dynamic array of a contract starts.
    expect(keccakWords(0n).toString(16)).toBe('290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e563');
  });
});

describe('a chain', () => {
  it('is read at one block, many questions to a request, each asked once', async () => {
    const { asked, get } = internet({ [at(5)]: { slots: { 1: 7n }, calls: { 'asset()': [at(9)] } } });
    const chain = await connect(1, { urls: ['one'], get });
    expect([chain.block, chain.time]).toEqual([998, TIME]);
    asked.length = 0;
    const [slot, asset, nothing, code, wallet] = await Promise.all([
      chain.slot(at(5), 1n),
      chain.call(at(5), selector('asset()')),
      chain.call(at(5), selector('owner()')),
      chain.code(at(5)),
      chain.code(at(6)),
      chain.slot(at(5), 1n),
    ]);
    expect([slot, asAddress(word(asset)), nothing, code, wallet]).toEqual([7n, at(9), undefined, '0x6080604052', '0x']);
    expect(asked).toEqual(['one 5']);
    // What was answered can be kept, and is enough to answer again without a network.
    const again = await connect(1, { block: 998, urls: ['nobody'], memory: chain.memory, get: () => Promise.reject(new Error('offline')) });
    expect(await again.slot(at(5), 1n)).toBe(7n);
  });

  it('goes on with the next endpoint when one cannot answer, and gives up with a reason', async () => {
    vi.useFakeTimers();
    try {
      const good = internet({ [at(5)]: { slots: { 1: 7n } } });
      const get = ((url: string, init: never) =>
        url === 'good'
          ? good.get(url, init)
          : Promise.resolve({ status: 429, json: async () => ({ error: { message: 'missing trie node' } }) })) as unknown as typeof fetch;
      const run = connect(1, { urls: ['busy', 'good'], get }).then((c) => c.slot(at(5), 1n));
      await vi.runAllTimersAsync();
      expect(await run).toBe(7n);
      const none = connect(1, { urls: ['busy'], get }).catch((e) => e.message);
      await vi.runAllTimersAsync();
      expect(await none).toBe('Could not read chain 1: missing trie node.');
    } finally {
      vi.useRealTimers();
    }
    await expect(connect(424242)).rejects.toThrow('No public endpoint is known for chain 424242');
    await expect(connect(1, { block: 5000, urls: ['one'], get: internet({}).get })).rejects.toThrow('Chain 1 has no block 5000.');
  });
});

/** Compiles one file and hands out what the readers need. */
function read(content: string, name: string) {
  const r = compileSources(solc, { 'a.sol': content }, (path) => ({ error: path }));
  expect(r.errors).toEqual([]);
  const byId = new Map<number, Node>();
  walk(r.sources['a.sol'].ast, (n) => byId.set(n.id, n));
  const contract = [...byId.values()].find((n) => n.nodeType === 'ContractDefinition' && n.name === name)!;
  const bases = (contract.linearizedBaseContracts as number[]).map((id) => byId.get(id)!);
  const text = (n: Node) => content.slice(Number(n.src.split(':')[0]), Number(n.src.split(':')[0]) + Number(n.src.split(':')[1]));
  return { byId, bases, text };
}

describe('where variables are', () => {
  it('is what the compiler says', () => {
    const source = `pragma solidity ^0.8.20;
type Share is uint128;
enum Phase { Open, Closed }
interface IThing {}
struct Small { uint64 a; bool b; address c; }
struct Big { uint256 x; Small[3] list; mapping(address => uint256) m; string name; }
contract Base { bool internal first; address internal who; uint256[50] private __gap; }
contract Other { uint8 internal constant SKIPPED = 3; Share internal s; Phase internal phase; IThing internal thing; bytes7 internal seven; }
contract Mine is Base, Other {
  uint256 internal immutable fixedAtBirth = 1;
  Small internal small; bytes32 internal h; Big internal big; uint16[20] internal many; uint16[] internal more;
  mapping(uint256 => mapping(address => Big)) internal deep; function() external internal callback; bool internal last;
}`;
    const out = JSON.parse(
      solc.compile(
        JSON.stringify({
          language: 'Solidity',
          sources: { 'a.sol': { content: source } },
          settings: { outputSelection: { '*': { '*': ['storageLayout'] } } },
        }),
      ),
    );
    const said = out.contracts['a.sol'].Mine.storageLayout.storage.map((v: any) => [v.label, v.slot, v.offset]);
    expect(said).toHaveLength(15);
    const { bases, byId } = read(source, 'Mine');
    expect(layoutOf(bases, byId).map((v) => [v.name, String(v.slot), v.offset])).toEqual(said);
  });
});

describe('how a call is addressed', () => {
  it('is what the compiler says, also for compilers that did not say it yet', () => {
    const { byId } = read(
      `pragma solidity ^0.8.20;
type Share is uint128; enum Phase { Open } interface IThing {} struct Pair { address a; uint96[2] b; IThing c; }
contract Calls {
  mapping(address => mapping(Phase => uint256)) public kept; Share[] public shares; uint public plain; Pair[] public pairs;
  function one(uint a, int8 b, address payable c, IThing d) external {}
  function two(Pair calldata p, Pair[] calldata q, uint256[2 + 1] calldata r) external {}
  function three(Share s, Phase p, bytes calldata b, string[] calldata t) external {}
}`,
      'Calls',
    );
    const known = [...byId.values()].filter((n) => n.functionSelector);
    expect(known).toHaveLength(7);
    for (const n of known) {
      const { functionSelector, ...older } = n;
      expect([n.name, selectorOf(older as Node, byId)]).toEqual([n.name, `0x${functionSelector}`]);
    }
    expect(selectorOf([...byId.values()].find((n) => n.nodeType === 'ContractDefinition')!, byId)).toBeUndefined();
  });
});

describe('what an expression is worth on a chain', () => {
  const source = `pragma solidity ^0.8.20;
interface IRegistry {
  struct Pool { address pool; uint256[2] weights; address[] tokens; }
  function pool(uint256 id) external view returns (Pool memory);
  function pair() external view returns (uint256, address);
  struct Kept { uint256 weight; address where; }
  function kept(uint256 id) external view returns (uint256 weight, address where);
  function batch() external view returns (Kept[] memory);
  function names(address who) external view returns (address);
}
library Lib { function twice(uint256 x) internal pure returns (uint256) { return x * 2; } }
contract Reads {
  using Lib for uint256;
  struct Entry { uint96 weight; address strategy; }
  struct Space { address hidden; address[] list; }
  enum Kind { A, B, C }
  bytes32 constant SPACE = keccak256("reads.space");
  address constant FIXED = 0x00000000000000000000000000000000000000AA;
  IRegistry public immutable registry;
  address immutable quiet;
  Entry[] entries;                       // 0
  mapping(address => Entry) byToken;     // 1
  mapping(uint256 => mapping(address => address)) deep; // 2
  uint16[] small;                        // 3
  address token; bool flag;              // 4
  constructor(IRegistry r) { registry = r; quiet = address(r); }
  function whoIsQuiet() external view returns (address) { return quiet; }
  function space() internal pure returns (Space storage $) { bytes32 slot = SPACE; assembly { $.slot := slot } }
  function choose(uint256 id) internal view returns (address) { if (id == 0) return token; return FIXED; }
  function named() internal view returns (address out) { out = token; }
  function overridden() internal view virtual returns (address) { return address(0); }
  bytes32 constant NAMESPACE = keccak256(abi.encode(uint256(keccak256("reads.namespace")) - 1)) & ~bytes32(uint256(0xff));
  bytes32 constant WRITTEN_OUT = 0x00000000000000000000000000000000000000000000000000000000000abc00;
  function namespace() private pure returns (Space storage $) { assembly { $.slot := WRITTEN_OUT } }
  function indirect() internal pure returns (Space storage) { return namespace(); }
  function fromStorage(Entry storage e) internal view returns (address) { return e.strategy; }
  function late(bool yes) internal view returns (address out) { if (!yes) { return FIXED; } out = token; }

  function constants() external pure returns (address) { return FIXED; }
  function packed() external view returns (address) { return token; }
  function fixedAtBirth() external view returns (address) { return address(registry); }
  function throughGetter() external view returns (address) { return quiet; }
  function mapped() external view returns (address) { return byToken[token].strategy; }
  function nested() external view returns (address) { return deep[1 + 2][token]; }
  function third() external view returns (uint256) { return small[2]; }
  function outside() external view returns (uint256) { return small[9]; }
  function everyEntry() external view returns (address a) { for (uint256 i = 0; i < entries.length; ++i) { a = entries[i].strategy; } }
  function inSpace() external view returns (address) { return space().hidden; }
  function listed() external view returns (address) { Space storage $ = space(); return $.list[$.list.length - 1]; }
  function answered() external view returns (address) { return registry.pool(3).pool; }
  function answeredArray() external view returns (address) { IRegistry.Pool memory p = registry.pool(3); return p.tokens[1]; }
  function answeredFixed() external view returns (uint256) { return registry.pool(3).weights[1]; }
  function second() external view returns (address) { (, address b) = registry.pair(); return b; }
  function told() external view returns (address) { return registry.names(address(this)); }
  function chosen() external view returns (address) { return choose(flag ? 1 : 0); }
  function byName() external view returns (address) { return named(); }
  function math() external pure returns (uint256) { return ((2 ** 10 - 24) / uint256(5)).twice() % 1000 + uint256(Kind.C); }
  function logic() external view returns (bool) { return !(flag && token == FIXED) || block.timestamp < 5; }
  function inNamespace() external pure returns (bytes32) { return NAMESPACE; }
  function behindTwo() external view returns (address) { return indirect().hidden; }
  function lent() external view returns (address) { return fromStorage(entries[1]); }
  function pointed() external view returns (address) { Entry storage e = byToken[token]; return e.strategy; }
  function afterIf() external view returns (address) { return late(flag); }
  function either() external view returns (address) { return !flag ? FIXED : address(uint160(uint256(uint160(token)) + 1)); }
  function bits() external view returns (uint256) { return ((7 & small[0]) | 8) - small.length + block.number % 1000; }
  function compared() external view returns (bool) { return (small[0] <= 5 && small[1] >= 6 && small[0] != small[1]) || small[1] > 9; }
  function inTuple() external view returns (address) { (address a, address b) = (FIXED, token); return a == b ? a : b; }
  function kindOf() external pure returns (uint8) { return uint8(Kind.B); }
  function batched() external view returns (address) { return registry.batch()[1].where; }
  function fieldOf() external view returns (address) { (, address w) = registry.kept(entries.length); return w; }
  function divided() external view returns (uint256) { return 5 / (entries.length - 2); }
  function sender() external view returns (address) { return msg.sender; }
  function given(address who) external view returns (address) { return byToken[who].strategy; }
}
contract Child is Reads { constructor(IRegistry r) Reads(r) {} function overridden() internal view override returns (address) { return token; } function dispatched() external view returns (address) { return overridden(); } }`;
  const { byId, bases, text } = read(source, 'Child');
  const [ME, REGISTRY, TOKEN] = [at(0x100), at(0x200), at(0x300)];
  const spot = keccak(new TextEncoder().encode('reads.space'));
  const world: World = {
    [ME]: {
      slots: {
        0: 2n,
        [String(keccakWords(0n))]: (BigInt(at(0x11)) << 96n) | 5n,
        [String(keccakWords(0n) + 1n)]: BigInt(at(0x12)) << 96n,
        [String(keccakWords(BigInt(TOKEN), 1n))]: BigInt(at(0x13)) << 96n,
        [String(keccakWords(BigInt(TOKEN), keccakWords(3n, 2n)))]: BigInt(at(0x14)),
        3: 3n,
        [String(keccakWords(3n))]: 0x0007_0006_0005n,
        4: (1n << 160n) | BigInt(TOKEN),
        [String(0xabc00)]: BigInt(at(0x23)),
        [String(spot)]: BigInt(at(0x15)),
        [String(spot + 1n)]: 2n,
        [String(keccakWords(spot + 1n) + 1n)]: BigInt(at(0x16)),
      },
      calls: { 'registry()': [REGISTRY], 'whoIsQuiet()': [at(0x17)] },
    },
    [REGISTRY]: {
      calls: {
        // One dynamic struct: where it starts, its address, two weights, where the list starts, the list.
        [selector('pool(uint256)') + words(3n)]: [32, at(0x18), 40, 60, 128, 2, at(0x19), at(0x1a)],
        'pair()': [1, at(0x1b)],
        // A list of two: where it starts, its length, the entries one after the other.
        'batch()': [32, 2, 1, at(0x20), 2, at(0x21)],
        [selector('kept(uint256)') + words(2n)]: [9, at(0x22)],
        [selector('names(address)') + words(BigInt(ME))]: [at(0x1c)],
      },
    },
  };
  const worth = async (name: string) => {
    const chain = await connect(1, { urls: ['one'], get: internet(world).get });
    const fn = effective(bases, name)!;
    const [scope] = expand(fn, byId, text, bases, { links: () => [], self: ME });
    const last = fn.body.statements.at(-1);
    const back = last.nodeType === 'Return' ? last.expression : last.body.statements[0].expression.rightHandSide;
    return evaluate({ chain, byId }, back, scope);
  };

  it.each([
    ['constants', [0xaan]],
    ['packed', [0x300n]],
    ['fixedAtBirth', [0x200n]],
    ['throughGetter', [0x17n]],
    ['mapped', [0x13n]],
    ['nested', [0x14n]],
    ['third', [7n]],
    ['everyEntry', [0x11n, 0x12n]],
    ['inSpace', [0x15n]],
    ['listed', [0x16n]],
    ['answered', [0x18n]],
    ['answeredArray', [0x1an]],
    ['answeredFixed', [60n]],
    ['second', [0x1bn]],
    ['told', [0x1cn]],
    ['chosen', [0xaan]],
    ['byName', [0x300n]],
    ['dispatched', [0x300n]],
    ['math', [402n]],
    ['logic', [1n]],
    ['inNamespace', [keccakWords(keccak(new TextEncoder().encode('reads.namespace')) - 1n) & ~0xffn]],
    ['behindTwo', [0x23n]],
    ['lent', [0x12n]],
    ['pointed', [0x13n]],
    ['afterIf', [0x300n]],
    ['either', [0x301n]],
    ['bits', [1008n]],
    ['compared', [1n]],
    ['inTuple', [0x300n]],
    ['kindOf', [1n]],
    ['batched', [0x21n]],
    ['fieldOf', [0x22n]],
  ])('%s', async (name, expected) => {
    expect(await worth(name)).toEqual(expected);
  });

  it.each(['outside', 'sender', 'given', 'divided'])('%s stays open instead of being guessed', async (name) => {
    expect(await worth(name)).toEqual([]);
  });

  it('gives the arguments of a call together', async () => {
    const chain = await connect(1, { urls: ['one'], get: internet(world).get });
    const fn = effective(bases, 'told')!;
    const [scope] = expand(fn, byId, text, bases, { links: () => [], self: ME });
    expect(await evaluateCall({ chain, byId }, fn.body.statements[0].expression, scope)).toEqual([
      { to: REGISTRY, data: selector('names(address)') + words(BigInt(ME)), args: [BigInt(ME)] },
    ]);
  });
});

// ---------- a whole vault ----------

const VAULT = (extra = '', before = '') => `pragma solidity ^0.8.20;
interface IERC20 { function balanceOf(address) external view returns (uint256); function approve(address, uint256) external returns (bool); function transfer(address, uint256) external returns (bool); function transferFrom(address, address, uint256) external returns (bool); }
interface IStrategy { function value() external view returns (uint256); }
contract Vault {
  address public owner; bool public paused;${before}
  IERC20 public asset; address public market; IStrategy public strategy;
  uint256 public totalSupply; mapping(address => uint256) public balanceOf;
  modifier onlyOwner() { require(msg.sender == owner, "owner"); _; }
  function totalAssets() public view returns (uint256) { return asset.balanceOf(address(this)) + strategy.value(); }
  function deposit(uint256 assets) external { uint256 shares = totalSupply == 0 ? assets : assets * totalSupply / totalAssets(); require(asset.transferFrom(msg.sender, address(this), assets)); totalSupply += shares; balanceOf[msg.sender] += shares; }
  function redeem(uint256 shares, address owner_) external { require(msg.sender == owner_, "not yours"); uint256 assets = shares * totalAssets() / totalSupply; balanceOf[msg.sender] -= shares; totalSupply -= shares; require(asset.transfer(msg.sender, assets)); }
  function invest() external onlyOwner { require(asset.approve(market, type(uint256).max)); }
  function setMarket(address m) external onlyOwner { market = m; }
  ${extra}
}`;
const STRATEGY = `pragma solidity ^0.8.20;
interface IConverter { function convert(uint256) external view returns (uint256); }
interface IFeed { function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80); }
contract Strategy {
  IConverter public immutable converter; IFeed internal feed;
  constructor(IConverter c, IFeed f) { converter = c; feed = f; }
  function value() external view returns (uint256) { (, int256 price, , uint256 updatedAt, ) = feed.latestRoundData(); require(price > 0 && block.timestamp - updatedAt < 1 days); return converter.convert(100) * uint256(price); }
}`;
const CONVERTER = (body: string) => `pragma solidity ^0.8.20;
interface IPool { function get_dy(int128, int128, uint256) external view returns (uint256); function get_virtual_price() external view returns (uint256); }
contract Converter { IPool public pool; function convert(uint256 x) external view returns (uint256) { return ${body}; } }`;
const [PROXY, CODE, OLD, STRAT, CONV, FEED, POOL, ASSET, OTHER, MARKET, OWNER, SAFE] = Array.from({ length: 12 }, (_, i) => at(0x1000 + i));
const UUPS = `function upgradeToAndCall(address to, bytes calldata) external onlyOwner { assembly { sstore(0, to) } }`;

function town(
  change: { converter?: string; vault?: string; proxy?: Account; feed?: Array<bigint | number>; marketFor?: string; owner?: string; supply?: bigint } = {},
): World {
  return {
    [PROXY]: {
      slots: { [String(IMPLEMENTATION)]: BigInt(CODE), 0: BigInt(change.owner ?? SAFE), 1: BigInt(ASSET), 2: BigInt(MARKET), 3: BigInt(STRAT) },
      calls: {
        'owner()': [change.owner ?? SAFE],
        'paused()': [0],
        'asset()': [ASSET],
        'totalSupply()': [change.supply ?? 10n ** 24n],
        'balanceOf(address)': [0],
        ...change.proxy?.calls,
      },
    },
    [CODE]: { source: { name: 'Vault', content: change.vault ?? VAULT(UUPS) } },
    [OLD]: { source: { name: 'Vault', content: VAULT(UUPS) } },
    [STRAT]: { slots: { 0: BigInt(FEED) }, calls: { 'converter()': [CONV] }, source: { name: 'Strategy', content: STRATEGY } },
    [CONV]: { slots: { 0: BigInt(POOL) }, source: { name: 'Converter', content: change.converter ?? CONVERTER('pool.get_dy(0, 1, x)') } },
    [FEED]: { calls: { 'latestRoundData()': change.feed ?? [1, 5, TIME, TIME - 600, 1] } },
    [POOL]: {},
    [ASSET]: { calls: { 'symbol()': [32, 4, BigInt(`0x${Buffer.from('USDT').toString('hex')}`) << 224n] } },
    [OTHER]: { calls: { 'symbol()': [BigInt(`0x${Buffer.from('USDC').toString('hex')}`) << 224n] } },
    [MARKET]: { calls: { 'asset()': [change.marketFor ?? ASSET] } },
    [SAFE]: { calls: { 'getThreshold()': [2], 'getOwners()': [32, 3, OWNER, POOL, FEED] } },
  };
}

async function check(world: World, options: Parameters<typeof internet>[1] = {}) {
  const { get, asked } = internet(world, options);
  const { deployed, chain, trouble } = await fetchLive(PROXY, 1, { urls: ['one'], get });
  expect(trouble).toBeUndefined();
  const { fetchDeployed, compileDeployed } = await import('../src/deployed');
  const compiled = compileDeployed(solc, deployed);
  expect(compiled.errors).toEqual([]);
  const live = await auditLive(deployed, compiled, {
    chain: chain!,
    compiler: async () => solc,
    source: (a, on, implementation): Promise<Deployed> => fetchDeployed(a, on, get, implementation),
  });
  const say = (id: Reading['id']) => live.settings.readings.filter((r) => r.id === id).map((r) => `${r.level}: ${r.says}`);
  return { ...live, deployed, asked, say };
}

describe('a deployed vault', () => {
  it('is followed into the contracts it asks, and the finding names the way there', async () => {
    const { deployed, contracts, findings, asked } = await check(town());
    expect(deployed).toMatchObject({ address: CODE, proxy: PROXY });
    expect(contracts.map((c) => [c.name, c.address, c.hops, c.unread])).toEqual([
      ['Strategy', STRAT, 1, undefined],
      ['', FEED, 2, 'no published source'],
      ['Converter', CONV, 2, undefined],
    ]);
    const spot = findings.filter((f) => f.rule === '4626-SPOT');
    expect(spot).toHaveLength(1);
    expect(spot[0]).toMatchObject({ contract: 'Vault', function: 'totalAssets', file: 'src/Vault.sol', severity: 'high' });
    expect(spot[0].path?.map((p) => `${p.contract}.${p.function}`)).toEqual(['Strategy.value', 'Converter.convert']);
    // Findings stay in the vault's own files, and each source is fetched once.
    expect(findings.every((f) => f.file === 'src/Vault.sol')).toBe(true);
    expect(asked.filter((a) => a === `source ${CONV}`)).toHaveLength(1);
    expect(contractsText(contracts)).toBe(
      `Also read, because the vault gets its numbers from them: Strategy ${STRAT}, Converter ${CONV}\nNot read: unknown ${FEED} (no published source)\n`,
    );
  });

  it('has nothing to answer for when the same contracts use a price that trades do not move', async () => {
    const { findings } = await check(town({ converter: CONVERTER('x * pool.get_virtual_price()') }));
    expect(findings.filter((f) => f.rule === '4626-SPOT')).toEqual([]);
  });

  it('says what it is set to, and stays calm when that is fine', async () => {
    const { settings, say } = await check(town());
    expect(settings).toMatchObject({ chain: 1, block: 998, time: TIME });
    expect(settings.readings.every((r) => r.level === 'ok')).toBe(true);
    expect(say('FIRST-DEPOSIT')).toEqual(['ok: The vault has depositors: the first-deposit attack is not possible in this state.']);
    expect(say('MARKET')).toEqual(["ok: The market it is connected to (0x0000…1009) is for the vault's own token, USDT."]);
    expect(say('ORACLE')).toEqual(['ok: The price feed 0x0000…1005 answered 10 minutes ago.']);
    // redeem() compares the sender with a parameter called owner_: that is not a power of the owner.
    expect(say('OWNER')).toEqual(['ok: The owner is 0x0000…100b, a multisig: 2 of 3 keys. It can call invest(), setMarket(), upgradeToAndCall().']);
    expect(say('UPGRADE')).toEqual(['ok: The code can be replaced by the owner, 0x0000…100b, a multisig: 2 of 3 keys.']);
    expect(settingsText(settings)).toContain('Settings, read at block 998 (2027-01-15 08:00 UTC)\n  ok    The vault has depositors');
  });

  it('is told apart from one that is set up wrong', async () => {
    const { settings, say } = await check(
      town({ supply: 0n, owner: OWNER, marketFor: OTHER, feed: [1, 5, TIME, TIME - 9 * 86400, 1], proxy: { calls: { 'paused()': [1] } } }),
    );
    expect(say('FIRST-DEPOSIT')[0]).toMatch(/^risk: The vault has no shares right now, and the share price follows the raw balance/);
    expect(say('MARKET')).toEqual([
      'risk: The vault is for USDT and lets 0x0000…1009 take it (asset.approve(market, type(uint256).max)), but that market is for USDC.',
    ]);
    expect(say('ORACLE')).toEqual(['risk: The price feed 0x0000…1005 last answered 9 days ago.']);
    expect(say('OWNER')[0]).toMatch(/^note: The owner is 0x0000…100a, a plain wallet: one key\./);
    expect(say('UPGRADE')[0]).toMatch(/^note: The code can be replaced by the owner, 0x0000…100a, a plain wallet/);
    expect(say('PAUSED')).toEqual(['note: It is paused right now.']);
    const text = settingsText(settings);
    expect(text.indexOf('RISK')).toBeLessThan(text.indexOf('note'));
    // A risk comes with what was asked and what was answered.
    expect(text).toContain(`${MARKET} asset(): ${OTHER}`);
  });

  it.each([
    [[1, -1n, TIME, TIME, 1], 'risk: The price feed 0x0000…1005 answers -1.'],
    [[1, 5, TIME, 0, 1], 'note: The price feed 0x0000…1005 does not say when it was last updated.'],
    [[1, 5, TIME, TIME - 30 * 3600, 1], 'note: The price feed 0x0000…1005 last answered 30 hours ago.'],
  ])('reads a price feed that answers %s', async (feed, says) => {
    expect((await check(town({ feed }))).say('ORACLE')).toEqual([says]);
  });

  it('notices that the last upgrade moved a variable, from the older code and the older state', async () => {
    const slotsAt = (of: string, slot: bigint, block: number) =>
      of === PROXY && slot === IMPLEMENTATION && block < 700 ? (block < 300 ? 0n : BigInt(OLD)) : undefined;
    const moved = await check(town({ vault: VAULT(UUPS, ' uint256 public fee;') }), { slotsAt });
    expect(moved.say('LAYOUT')).toEqual([
      'risk: The last upgrade (block 700) moved 5 variables in storage: asset was in slot 1 and is looked for in slot 2. Slot 1 is now read as fee.',
    ]);
    const kept = await check(town({ vault: VAULT(`${UUPS} uint256 public fee;`) }), { slotsAt });
    expect(kept.say('LAYOUT')).toEqual(['ok: The last upgrade (block 700) left every variable where it was.']);
  });

  it('knows other ways to be replaced, and says when it does not know', async () => {
    const admin = (who: Account): World => {
      const world = town({ vault: VAULT() });
      world[PROXY].slots![String(ADMIN)] = BigInt(OTHER);
      world[OTHER] = who;
      return world;
    };
    const timelock = await check(admin({ calls: { 'getMinDelay()': [172800] } }));
    expect(timelock.say('UPGRADE')).toEqual(['ok: The code can be replaced by 0x0000…1008, a timelock with a delay of 2 days.']);
    const behind = await check(admin({ calls: { 'owner()': [OWNER] } }));
    expect(behind.say('UPGRADE')).toEqual(['note: The code can be replaced by 0x0000…1008, a contract that belongs to 0x0000…100a, a plain wallet: one key.']);
    expect((await check(town({ vault: VAULT() }))).say('UPGRADE')).toEqual(['note: The code can be replaced. Who can do it was not found.']);
    const role = `bytes32 constant UPGRADER = "u"; mapping(bytes32 => mapping(address => bool)) roles; modifier onlyRole(bytes32 r) { require(roles[r][msg.sender]); _; }
  function upgradeTo(address to) external { _authorizeUpgrade(to); } function _authorizeUpgrade(address) internal onlyRole(UPGRADER) {}`;
    expect((await check(town({ vault: VAULT(role) }))).say('UPGRADE')).toEqual(['ok: The code can be replaced by whoever has UPGRADER.']);
  });

  it('can come from a beacon, be a fixed copy, or belong to nobody', async () => {
    const BEACON = 0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50n;
    const beacon = town({ vault: VAULT() });
    beacon[PROXY].slots = { ...beacon[PROXY].slots, [String(IMPLEMENTATION)]: 0n, [String(BEACON)]: BigInt(OTHER) };
    beacon[OTHER] = { calls: { 'implementation()': [CODE], 'owner()': [SAFE] } };
    const fromBeacon = await check(beacon);
    expect(fromBeacon.deployed.address).toBe(CODE);
    expect(fromBeacon.say('UPGRADE')).toEqual([
      'ok: The code comes from a beacon and can be replaced there: 0x0000…1008, a contract that belongs to 0x0000…100b, a multisig: 2 of 3 keys.',
    ]);
    const copy = town();
    copy[PROXY].code = `0x363d3d373d3d3d363d73${CODE.slice(2)}5af43d82803e903d91602b57fd5bf3`;
    expect((await check(copy)).say('UPGRADE')).toEqual(['ok: It is a fixed copy of 0x0000…1001 (ERC-1167). The code cannot be replaced.']);
    const nobody = town({ owner: at(0) });
    expect((await check(nobody)).say('OWNER')).toEqual(['ok: Nobody owns it: owner() is the zero address.']);
    // A wallet that borrows a contract's code is still one key (EIP-7702).
    const borrowed = town({ owner: OWNER });
    borrowed[OWNER] = { code: `0xef0100${SAFE.slice(2)}` };
    expect((await check(borrowed)).say('OWNER')[0]).toMatch(/^note: The owner is 0x0000…100a, a wallet: one key\./);
  });

  it('is only called empty when nobody locked shares away', async () => {
    const locked = town({ supply: 1000n, proxy: { calls: { 'balanceOf(address)': [1000] } } });
    expect((await check(locked)).say('FIRST-DEPOSIT')).toEqual(['ok: The vault has depositors: the first-deposit attack is not possible in this state.']);
    const one = await check(town({ supply: 1n }));
    expect(one.say('FIRST-DEPOSIT')[0]).toMatch(/^risk: The vault has one unit of a share right now/);
  });

  it('says which contracts could not be read, and stops at a limit', async () => {
    const broken = await check(town({ converter: 'pragma solidity ^0.8.20; contract Converter { nonsense }' }));
    expect(broken.contracts.find((c) => c.address === CONV)?.unread).toMatch(/^it does not compile here/);
    expect(broken.findings.filter((f) => f.rule === '4626-SPOT')).toEqual([]);
    const { get } = internet(town());
    const { deployed, chain } = await fetchLive(PROXY, 1, { urls: ['one'], get });
    const { fetchDeployed, compileDeployed } = await import('../src/deployed');
    const source = (a: string, on: number, implementation?: string) => fetchDeployed(a, on, get, implementation);
    const near = await auditLive(deployed, compileDeployed(solc, deployed), { chain: chain!, compiler: async () => solc, source, maxHops: 1 });
    expect(near.contracts.map((c) => c.name)).toEqual(['Strategy']);
  });

  it('still gives its source when the chain does not answer', async () => {
    vi.useFakeTimers();
    try {
      const { get } = internet(town());
      const deaf = ((url: string, init: never) => (url === 'one' ? Promise.reject(new Error('fetch failed')) : get(url, init))) as unknown as typeof fetch;
      const run = fetchLive(CODE, 1, { urls: ['one'], get: deaf });
      await vi.runAllTimersAsync();
      expect(await run).toMatchObject({ deployed: { name: 'src/Vault.sol:Vault' }, chain: undefined, trouble: 'Could not read chain 1: fetch failed.' });
    } finally {
      vi.useRealTimers();
    }
  });
});
