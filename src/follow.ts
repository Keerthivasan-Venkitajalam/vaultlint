// The contracts a deployed vault gets its numbers from. `totalAssets()` asks a strategy, the strategy
// asks a price feed, the feed asks a pool: the mistake is often two contracts away from the vault.
// Which contract stands behind `strategy` is read from the chain, its source comes from Sourcify, and
// the rules then walk through all of them as if they were one program.
import { typeOf, walk, type Node } from './ast';
import { asAddress, word, type Chain } from './chain';
import type { CompileResult, Solc } from './compile-core';
import { compileDeployed, fetchDeployed, type Deployed } from './deployed';
import { evaluate, selectorOf, type Reader } from './evaluate';
import { answering } from './links';
import { calleeName, calleeOf, calls, effective, expand, isPublic, params, type Links, type Scope, type Target } from './scope';
import { SPOT, VALUE } from './vaults';

export interface FollowTools {
  chain: Chain;
  /** The compiler for a version such as "0.6.12+commit.27d51765". */
  compiler: (version: string) => Promise<Solc>;
  /** Published source of an address. Sourcify, unless told otherwise. */
  source?: (address: string, chain: number, implementation?: string) => Promise<Deployed>;
  /** Contracts away from the vault. */
  maxHops?: number;
  /** Contracts read in all. */
  maxContracts?: number;
}

export interface Contract {
  /** What the vault calls: the proxy, when there is one. */
  address: string;
  implementation?: string;
  name: string;
  hops: number;
  /** The contract and what it inherits; empty when there is no source. */
  bases: Node[];
  /** Why its source could not be used, when it could not. */
  unread?: string;
}

export interface World {
  /** The vault's own compile with the followed contracts' sources next to it, under "0x…/path.sol". */
  result: CompileResult;
  links: Links;
  /** Where the vault itself is. */
  self: string;
  contracts: Contract[];
}

interface Known {
  bases: Node[];
  name: string;
}
const SIDE_BY_SIDE = 3;

/** Calls that say nothing about value beyond the answer itself. */
const PLAIN =
  /^(balanceOf|transfer|transferFrom|approve|allowance|decimals|symbol|name|totalSupply|safe\w*|permit|DOMAIN_SEPARATOR|hasRole|owner|supportsInterface)$/;

/** Node ids and file numbers start from zero in every compile. Shifted, many compiles can live side by side. */
const SPACING = 100_000_000;
const REFERENCES = new Set(['id', 'referencedDeclaration', 'scope', 'linearizedBaseContracts', 'overloadedDeclarations', 'baseFunctions', 'declaration']);
export function shift(ast: unknown, by: number): void {
  const moved = (v: unknown): unknown => (typeof v === 'number' ? (v > 0 ? v + by : v) : Array.isArray(v) ? v.map(moved) : v);
  const visit = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const x of n) visit(x);
      return;
    }
    const node = n as Record<string, unknown>;
    for (const [key, v] of Object.entries(node)) {
      if (REFERENCES.has(key)) node[key] = moved(v);
      else if ((key === 'src' || key === 'nameLocation') && typeof v === 'string') {
        const [start, length, file] = v.split(':');
        node[key] = `${start}:${length}:${Number(file) + by}`;
      } else if (key !== 'typeDescriptions') visit(v);
    }
  };
  visit(ast);
}

/** The contract a compile is about, and what it inherits, most derived first. */
export function contractOf(result: CompileResult, d: Deployed, byId: Map<number, Node>): Node[] {
  const at = d.name.lastIndexOf(':');
  const main = (result.sources[d.name.slice(0, at)]?.ast.nodes as Node[] | undefined)?.find(
    (n) => n.nodeType === 'ContractDefinition' && n.name === d.name.slice(at + 1),
  );
  return main ? ((main.linearizedBaseContracts as number[]).map((id) => byId.get(id)).filter(Boolean) as Node[]) : [];
}

const IMPLEMENTATION = [
  0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbcn, // ERC-1967
  0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3n, // OpenZeppelin before ERC-1967
];
export const BEACON = 0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50n;

/** The code a proxy runs at the block being read. Sourcify only knows today's. */
export async function implementationOf(chain: Chain, at: string): Promise<string | undefined> {
  const [direct, older, beacon] = await Promise.all([...IMPLEMENTATION, BEACON].map(async (slot) => asAddress(await chain.slot(at, slot))));
  if (direct ?? older) return direct ?? older;
  return beacon ? asAddress(word(await chain.call(beacon, '0x5c60da1b'))) : undefined;
}

export async function follow(vault: Deployed, compiled: CompileResult, tools: FollowTools): Promise<World> {
  const { chain, maxHops = 4, maxContracts = 16 } = tools;
  const source = tools.source ?? ((a: string, on: number, implementation?: string) => fetchDeployed(a, on, fetch, implementation));
  const self = (vault.proxy ?? vault.address).toLowerCase();
  const result: CompileResult = { ...compiled, sources: { ...compiled.sources } };
  const byId = new Map<number, Node>();
  const content = new Map<string, string>();
  const learn = (r: CompileResult) => {
    for (const s of Object.values(r.sources)) {
      walk(s.ast, (n) => byId.set(n.id, n));
      content.set(String(s.ast.src).split(':')[2], s.content);
    }
  };
  learn(compiled);
  const nodeText = (n: Node) => {
    const [start, length, file] = n.src.split(':');
    return (content.get(file) ?? '').slice(Number(start), Number(start) + Number(length));
  };
  const reader: Reader = { chain, byId };
  const bases = contractOf(compiled, vault, byId);
  const contracts: Contract[] = [];
  // A pool's answer is known to move; how it works that out does not matter.
  const skip = (name: string) => PLAIN.test(name) || SPOT.test(name);
  const known = new Map<string, Known>([[self, { bases, name: bases[0]?.name ?? '' }]]);
  /** The same code at two addresses is read once. */
  const code = new Map<string, Known>();

  /** Fetches a few sources side by side (Sourcify is free and shared), then compiles them one after the other. */
  const read = async (list: string[], hops: number) => {
    const entries = list.map((at): Contract => ({ address: at, name: '', hops, bases: [] }));
    contracts.push(...entries);
    const sources: Array<Deployed | string> = [];
    for (let i = 0; i < list.length; i += SIDE_BY_SIDE)
      sources.push(
        ...(await Promise.all(
          list.slice(i, i + SIDE_BY_SIDE).map(async (at) => {
            const implementation = await implementationOf(chain, at);
            return source(at, chain.id, implementation).catch((e) => (e instanceof Error ? e.message : String(e)));
          }),
        )),
      );
    for (const [i, d] of sources.entries()) {
      const at = list[i];
      let found: Known = { bases: [], name: '' };
      if (typeof d === 'string') entries[i].unread = /written in (\w+)/.exec(d)?.[0] ?? (/no verified source/.test(d) ? 'no published source' : d);
      else {
        entries[i].implementation = d.proxy ? d.address.toLowerCase() : undefined;
        entries[i].name = d.name.slice(d.name.lastIndexOf(':') + 1);
        const same = code.get(d.address.toLowerCase());
        if (same) found = same;
        else {
          found.name = entries[i].name;
          try {
            const r = compileDeployed(await tools.compiler(d.compiler), d);
            if (r.errors.length) throw new Error(r.errors[0].split('\n')[0]);
            const by = SPACING * (code.size + 1);
            for (const s of Object.values(r.sources)) {
              shift(s.ast, by);
              result.sources[`${at}/${s.path}`] = { ...s, path: `${at}/${s.path}` };
            }
            learn(r);
            found.bases = contractOf(r, d, byId);
          } catch (e) {
            entries[i].unread = `it does not compile here (${e instanceof Error ? e.message : e})`;
          }
          code.set(d.address.toLowerCase(), found);
        }
      }
      entries[i].bases = found.bases;
      known.set(at, found);
    }
  };

  const found = new Map<number, Target[]>();
  const looked = new Set<string>();
  const links: Links = (c) => found.get(c.id) ?? [];
  const same = (a: Node, b: Node) => {
    const [x, y] = [selectorOf(a, byId), selectorOf(b, byId)];
    return x && y ? x === y : params(a).length === params(b).length;
  };
  const starts = VALUE.map((name) => effective(bases, name)).filter((f): f is Node => !!f && isPublic(f));
  for (let hop = 1; hop <= maxHops; hop++) {
    // First everything that is asked at this distance, all at once, then who answers.
    const asked: Array<Promise<{ call: Node; to: string[] }>> = [];
    for (const fn of starts)
      for (const s of expand(fn, byId, nodeText, bases, { links, self })) {
        if (s.hops !== hop - 1) continue;
        for (const call of calls(s.body)) {
          const callee = calleeOf(call);
          if (callee?.nodeType !== 'MemberAccess' || !/^contract /.test(typeOf(callee.expression)) || skip(calleeName(call))) continue;
          const key = `${call.id}|${pathOf(s)}`;
          if (looked.has(key)) continue;
          looked.add(key);
          asked.push(
            evaluate(reader, callee.expression, s).then((values) => ({
              call,
              to: values.map((v) => asAddress(v)).filter((at): at is string => !!at && at !== s.self),
            })),
          );
        }
      }
    const answers = (await Promise.all(asked)).filter((a) => a.to.length);
    const fresh = [...new Set(answers.flatMap((a) => a.to))].filter((at) => !known.has(at)).slice(0, maxContracts - contracts.length);
    if (fresh.length) await read(fresh, hop);
    let more = false;
    for (const { call, to } of answers)
      for (const at of to) {
        const there = known.get(at);
        const list = found.get(call.id) ?? [];
        if (!there || list.some((t) => t.address === at)) continue;
        list.push({ address: at, name: there.name, bases: there.bases, fn: answering(there.bases, byId.get(calleeOf(call)?.referencedDeclaration), same) });
        found.set(call.id, list);
        more = true;
      }
    if (!more) break;
  }
  return { result, links, self, contracts };
}

/** The calls that lead to a body, so that the same helper reached in two ways is looked at twice. */
const pathOf = (s: Scope): string => (s.from ? `${pathOf(s.from.scope)}>${s.from.call.id}@${s.self}` : `${s.of.id}`);
