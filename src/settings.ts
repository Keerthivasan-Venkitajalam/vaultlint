// What a deployed vault is set to right now. The code can be right and the vault still in danger: it
// is empty, one key can replace it, the market it lends to is for another token. None of that is in
// the source, and all of it can be read by anyone. Every reading names the block, what was asked and
// what was answered; what cannot be read is left out, not guessed.
import { collect, typeOf, walk, type Node } from './ast';
import { asAddress, word, type Chain } from './chain';
import type { CompileResult } from './compile-core';
import { compileDeployed, fetchDeployed, type Deployed } from './deployed';
import type { Finding } from './detectors';
import { address, evaluate, evaluateCall, type Reader } from './evaluate';
import { BEACON, contractOf, type FollowTools, type World } from './follow';
import { selector, words } from './keccak';
import { layoutOf, sizeOf, type Variable } from './layout';
import { calleeName, calleeOf, calls, effective, expand, isPublic, params, type Scope } from './scope';
import { openToAnyone, VALUE } from './vaults';

/** risk: something is wrong now. note: worth knowing before trusting it. ok: looked at, and fine. */
export type Level = 'risk' | 'note' | 'ok';

export interface Reading {
  id: 'FIRST-DEPOSIT' | 'MARKET' | 'ORACLE' | 'LAYOUT' | 'OWNER' | 'UPGRADE' | 'PAUSED';
  level: Level;
  /** One sentence, for a person. */
  says: string;
  /** What that rests on. */
  asked: Array<{ of: string; what: string; answer: string }>;
}

export interface Settings {
  chain: number;
  block: number;
  /** Seconds. */
  time: number;
  readings: Reading[];
}

type Asked = Reading['asked'];

interface Ctx {
  chain: Chain;
  reader: Reader;
  bases: Node[];
  self: string;
  nodeText: (n: Node) => string;
  world: World;
  tools: FollowTools;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const NOBODY = `0x${'0'.repeat(40)}`;
const DEAD = '0x000000000000000000000000000000000000dead';

export async function readSettings(vault: Deployed, compiled: CompileResult, world: World, findings: Finding[], tools: FollowTools): Promise<Settings> {
  const { chain } = tools;
  const byId = new Map<number, Node>();
  const content = new Map<string, string>();
  for (const s of Object.values(world.result.sources)) {
    walk(s.ast, (n) => byId.set(n.id, n));
    content.set(String(s.ast.src).split(':')[2], s.content);
  }
  const nodeText = (n: Node) => {
    const [start, length, file] = n.src.split(':');
    return (content.get(file) ?? '').slice(Number(start), Number(start) + Number(length));
  };
  const ctx: Ctx = { chain, reader: { chain, byId }, bases: contractOf(compiled, vault, byId), self: world.self, nodeText, world, tools };
  const looks = [
    firstDeposit(ctx, findings),
    market(ctx),
    oracles(ctx),
    vault.proxy ? layout(ctx, vault) : undefined,
    owner(ctx),
    upgrade(ctx, vault),
    paused(ctx),
  ];
  const readings = (await Promise.all(looks)).flat().filter((r): r is Reading => !!r);
  const order: Level[] = ['risk', 'note', 'ok'];
  return { chain: chain.id, block: chain.block, time: chain.time, readings: readings.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level)) };
}

/** Asks a function without parameters, and writes down that it did. */
async function ask(ctx: Pick<Ctx, 'chain'>, of: string, name: string, asked: Asked, args: bigint[] = [], types = ''): Promise<bigint | undefined> {
  const v = word(await ctx.chain.call(of, selector(`${name}(${types})`) + words(...args)));
  if (v !== undefined) asked.push({ of, what: `${name}(${args.map((a) => (types.startsWith('address') ? address(a) : a)).join(', ')})`, answer: String(v) });
  return v;
}

/** A public function or variable without parameters that the contract has. */
const has = (ctx: Ctx, name: string) =>
  ctx.bases.some((b) =>
    (b.nodes as Node[]).some(
      (n) =>
        n.name === name &&
        ((n.nodeType === 'FunctionDefinition' && n.body && isPublic(n) && !params(n).length) ||
          (n.nodeType === 'VariableDeclaration' && n.stateVariable && n.visibility === 'public')),
    ),
  );

// ---------- can the first depositor be robbed right now ----------

async function firstDeposit(ctx: Ctx, findings: Finding[]): Promise<Reading | undefined> {
  if (!effective(ctx.bases, 'deposit')) return undefined;
  const asked: Asked = [];
  const supply = await ask(ctx, ctx.self, 'totalSupply', asked);
  if (supply === undefined) return undefined;
  const locked = (await ask(ctx, ctx.self, 'balanceOf', asked, [BigInt(NOBODY)], 'address')) ?? 0n;
  const dead = (await ask(ctx, ctx.self, 'balanceOf', asked, [BigInt(DEAD)], 'address')) ?? 0n;
  const exposed = findings.find((f) => f.rule === '4626-DONATION') ?? findings.find((f) => f.rule === '4626-OFFSET');
  const made = supply === 0n ? 'no shares' : supply === 1n ? 'one unit of a share' : `${supply} units of a share`;
  // A thousand of the smallest units is what careful vaults lock away for good.
  if (supply <= 1000n && locked + dead < 1000n) {
    if (exposed?.rule === '4626-DONATION')
      return {
        id: 'FIRST-DEPOSIT',
        level: 'risk',
        says: `There are ${made} right now, and the share price follows the raw balance. The next deposit can be taken with a donation (the inflation attack).`,
        asked,
      };
    if (exposed)
      return {
        id: 'FIRST-DEPOSIT',
        level: 'note',
        says: `There are ${made} right now and no virtual-share offset. A donation can make the next depositor lose part of the deposit, at a cost to whoever sends it.`,
        asked,
      };
    return { id: 'FIRST-DEPOSIT', level: 'ok', says: `There are ${made} yet. The code does not let a donation set the price of the first one.`, asked };
  }
  return { id: 'FIRST-DEPOSIT', level: 'ok', says: 'The vault has depositors: the first-deposit attack is not possible in this state.', asked };
}

// ---------- is the market for the same token ----------

/** What markets call the token they are for. `token()` is not here: pools use it for their own shares. */
const FOR = ['asset', 'underlying', 'loanTokenAddress', 'UNDERLYING_ASSET_ADDRESS'];
const APPROVES = /^(approve|safeApprove|forceApprove|safeIncreaseAllowance|increaseAllowance|safeApproveWithRetry)$/;

async function assetOf(ctx: Ctx): Promise<{ name: string; at: string } | undefined> {
  for (const name of ['asset', 'underlying', 'want', 'token', 'baseToken']) {
    if (!has(ctx, name)) continue;
    const at = asAddress(word(await ctx.chain.call(ctx.self, selector(`${name}()`))));
    if (at) return { name, at };
  }
  return undefined;
}

async function symbol(ctx: Ctx, token: string): Promise<string> {
  const data = await ctx.chain.call(token, selector('symbol()'));
  if (!data) return short(token);
  // A string, or 32 bytes from tokens older than that habit.
  const bytes = (data.length > 66 ? data.slice(130, 130 + 2 * Number(word(data, 1) ?? 0n)) : data.slice(2)).match(/../g) ?? [];
  return (
    bytes
      .map((h) => String.fromCharCode(Number.parseInt(h, 16)))
      .join('')
      .replace(/[^\x20-\x7e]/g, '')
      .slice(0, 24) || short(token)
  );
}

async function market(ctx: Ctx): Promise<Reading[]> {
  const asset = await assetOf(ctx);
  if (!asset) return [];
  const spenders = new Map<string, { of: string; line: string }>();
  // Every place where the vault, or a contract it counts on, lets somebody take the asset.
  const contracts: Array<{ bases: Node[]; self: string }> = [
    { bases: ctx.bases, self: ctx.self },
    ...ctx.world.contracts.filter((c) => c.hops === 1 && c.bases.length).map((c) => ({ bases: c.bases, self: c.address })),
  ];
  for (const { bases, self } of contracts)
    for (const b of bases)
      for (const fn of b.nodes as Node[]) {
        if (fn.nodeType !== 'FunctionDefinition' || !fn.body) continue;
        const s: Scope = { body: fn.body, names: new Map(), alias: new Map(), of: fn, given: new Map(), bases, self, hops: 0 };
        for (const c of calls(fn.body)) {
          const callee = calleeOf(c);
          if (!APPROVES.test(calleeName(c)) || callee?.nodeType !== 'MemberAccess') continue;
          const args = (c.arguments ?? []) as Node[];
          const [token, spender] = /^type\(library/.test(typeOf(callee.expression)) ? args : [callee.expression, args[0]];
          if (!token || !spender) continue;
          if (!(await evaluate(ctx.reader, token, s)).some((v) => address(v) === asset.at)) continue;
          for (const v of await evaluate(ctx.reader, spender, s))
            if (asAddress(v) && !spenders.has(address(v))) spenders.set(address(v), { of: self, line: ctx.nodeText(c).replace(/\s+/g, ' ') });
        }
      }
  const out: Reading[] = [];
  const right: string[] = [];
  const asked: Asked = [{ of: ctx.self, what: `${asset.name}()`, answer: asset.at }];
  for (const [at, from] of spenders)
    for (const name of FOR) {
      const what = asAddress(word(await ctx.chain.call(at, selector(`${name}()`))));
      if (!what) continue;
      const entry = { of: at, what: `${name}()`, answer: what };
      if (what === asset.at) {
        right.push(at);
        asked.push(entry);
      } else if ((await ctx.chain.code(what)) !== '0x')
        out.push({
          id: 'MARKET',
          level: 'risk',
          says: `The vault is for ${await symbol(ctx, asset.at)} and lets ${short(at)} take it (${from.line}), but that market is for ${await symbol(ctx, what)}.`,
          asked: [{ of: ctx.self, what: `${asset.name}()`, answer: asset.at }, entry],
        });
      break;
    }
  if (right.length)
    out.push({
      id: 'MARKET',
      level: 'ok',
      says: `${right.length === 1 ? `The market it is connected to (${short(right[0])}) is` : `The ${right.length} markets it is connected to are`} for the vault's own token, ${await symbol(ctx, asset.at)}.`,
      asked,
    });
  return out;
}

// ---------- do the price feeds answer, and when did they last ----------

const HOUR = 3600;
const since = (seconds: number) =>
  seconds < 2 * HOUR
    ? `${Math.round(seconds / 60)} minutes`
    : seconds < 48 * HOUR
      ? `${Math.round(seconds / HOUR)} hours`
      : `${Math.round(seconds / (24 * HOUR))} days`;

async function oracles(ctx: Ctx): Promise<Reading[]> {
  const feeds = new Map<string, string>();
  for (const name of VALUE) {
    const fn = effective(ctx.bases, name);
    if (!fn) continue;
    for (const s of expand(fn, ctx.reader.byId, ctx.nodeText, ctx.bases, { links: ctx.world.links, self: ctx.self }))
      for (const c of calls(s.body))
        if (calleeName(c) === 'latestRoundData') for (const { to, data } of await evaluateCall(ctx.reader, c, s)) feeds.set(to, data);
  }
  const out: Reading[] = [];
  for (const [of, data] of feeds) {
    const answer = await ctx.chain.call(of, data);
    const [price, updated] = [word(answer, 1), word(answer, 3)];
    if (price === undefined || updated === undefined) continue;
    const asked: Asked = [{ of, what: 'latestRoundData()', answer: `answer ${BigInt.asIntN(256, price)}, updatedAt ${updated}` }];
    const age = ctx.chain.time - Number(updated);
    if (BigInt.asIntN(256, price) <= 0n)
      out.push({ id: 'ORACLE', level: 'risk', says: `The price feed ${short(of)} answers ${BigInt.asIntN(256, price)}.`, asked });
    else if (updated === 0n) out.push({ id: 'ORACLE', level: 'note', says: `The price feed ${short(of)} does not say when it was last updated.`, asked });
    // Chainlink feeds that move little still answer once a day.
    else if (age > 26 * HOUR)
      out.push({ id: 'ORACLE', level: age > 7 * 24 * HOUR ? 'risk' : 'note', says: `The price feed ${short(of)} last answered ${since(age)} ago.`, asked });
    else out.push({ id: 'ORACLE', level: 'ok', says: `The price feed ${short(of)} answered ${since(Math.max(0, age))} ago.`, asked });
  }
  return out;
}

// ---------- did the last upgrade move the variables ----------

/** Asks at a few blocks between two at a time, until the last change of a slot is found. */
async function lastChange(chain: Chain, of: string, slot: bigint, now: bigint): Promise<{ block: number; before: bigint } | undefined> {
  let [low, high] = [0, chain.block];
  let before = 0n;
  while (high - low > 1) {
    const step = Math.max(1, Math.floor((high - low) / 9));
    const points = Array.from({ length: 8 }, (_, i) => low + step * (i + 1)).filter((b) => b < high);
    const values = await Promise.all(points.map((b) => chain.slot(of, slot, b)));
    const last = values.findLastIndex((v) => v !== now);
    if (last >= 0) {
      low = points[last];
      before = values[last];
    }
    high = points[last + 1] ?? high;
  }
  return before ? { block: high, before } : undefined;
}

async function layout(ctx: Ctx, vault: Deployed): Promise<Reading | undefined> {
  const slot = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbcn;
  const now = await ctx.chain.slot(ctx.self, slot);
  if (address(now) !== vault.address.toLowerCase()) return undefined;
  let old: Deployed;
  let change: { block: number; before: bigint } | undefined;
  try {
    // Needs a node that keeps old state, and the older code published.
    change = await lastChange(ctx.chain, ctx.self, slot, now);
    if (!change) return undefined;
    const source = ctx.tools.source ?? ((a: string, on: number) => fetchDeployed(a, on));
    old = await source(address(change.before), ctx.chain.id);
  } catch {
    return undefined;
  }
  const result = compileDeployed(await ctx.tools.compiler(old.compiler), old);
  if (result.errors.length) return undefined;
  const byId = new Map<number, Node>();
  for (const s of Object.values(result.sources)) walk(s.ast, (n) => byId.set(n.id, n));
  const bases = contractOf(result, old, byId);
  if (!bases.length) return undefined;
  const moved = compareLayouts(layoutOf(bases, byId), layoutOf(ctx.bases, ctx.reader.byId), byId, ctx.reader.byId);
  const asked: Asked = [
    { of: ctx.self, what: `implementation slot at block ${change.block - 1}`, answer: address(change.before) },
    { of: ctx.self, what: `implementation slot at block ${change.block}`, answer: address(now) },
  ];
  if (!moved.length) return { id: 'LAYOUT', level: 'ok', says: `The last upgrade (block ${change.block}) left every variable where it was.`, asked };
  const [first] = moved;
  const there = first.now ? `. Slot ${first.from.slot} is now read as ${first.now}` : '';
  for (const m of moved.slice(0, 4)) {
    const v = await ctx.chain.slot(ctx.self, m.from.slot);
    asked.push({ of: ctx.self, what: `slot ${m.from.slot}, before ${m.name}${m.now ? `, now ${m.now}` : ''}`, answer: `0x${v.toString(16)}` });
  }
  return {
    id: 'LAYOUT',
    level: 'risk',
    says: `The last upgrade (block ${change.block}) moved ${moved.length === 1 ? 'a variable' : `${moved.length} variables`} in storage: ${first.name} was in slot ${first.from.slot} and is looked for in slot ${first.to.slot}${there}.`,
    asked,
  };
}

interface Moved {
  name: string;
  from: Variable;
  to: Variable;
  /** What the new code takes the old place for. */
  now?: string;
}

/** Variables that two versions of a contract keep in different places. */
export function compareLayouts(old: Variable[], now: Variable[], oldIds: Map<number, Node>, ids: Map<number, Node>): Moved[] {
  // Several bases can have a private variable of the same name (`__gap`, for one).
  const key = (v: Variable, byId: Map<number, Node>) => `${byId.get(v.declaration.scope)?.name}.${v.name}`;
  const once = (list: Variable[], byId: Map<number, Node>, by: (v: Variable) => string) => {
    const count = new Map<string, number>();
    for (const v of list) count.set(by(v), (count.get(by(v)) ?? 0) + 1);
    return (v: Variable) => count.get(by(v)) === 1 && !/gap/i.test(v.name) && byId.has(v.declaration.id);
  };
  const [oldOnce, nowOnce] = [once(old, oldIds, (v) => v.name), once(now, ids, (v) => v.name)];
  const out: Moved[] = [];
  for (const from of old) {
    const to = now.find((v) => key(v, ids) === key(from, oldIds)) ?? (oldOnce(from) ? now.find((v) => v.name === from.name && nowOnce(v)) : undefined);
    if (!to || /gap/i.test(from.name) || (to.slot === from.slot && to.offset === from.offset)) continue;
    const taken = now.find((v) => {
      const size = sizeOf(v.type, ids);
      return v.slot === from.slot ? v.offset === from.offset : size.slots !== undefined && v.slot < from.slot && v.slot + size.slots > from.slot;
    });
    out.push({ name: from.name, from, to, now: taken && !/gap/i.test(taken.name) ? taken.name : undefined });
  }
  return out;
}

// ---------- who can change it ----------

interface Who {
  /** One key is enough. */
  alone: boolean;
  says: string;
}

/** What stands behind an address: a wallet, a multisig, a delay, or another contract. */
async function who(ctx: Ctx, at: string, asked: Asked, depth = 0): Promise<Who> {
  const code = await ctx.chain.code(at);
  asked.push({ of: at, what: 'code', answer: code === '0x' ? 'none' : `${code.slice(0, 10)}…` });
  if (code === '0x') return { alone: true, says: `${short(at)}, a plain wallet: one key` };
  // EIP-7702: a wallet that borrows the code of a contract. Its key still signs for everything.
  if (code.startsWith('0xef0100')) return { alone: true, says: `${short(at)}, a wallet: one key` };
  const threshold = await ask(ctx, at, 'getThreshold', asked);
  const owners = threshold ? word(await ctx.chain.call(at, selector('getOwners()')), 1) : undefined;
  if (threshold && owners) {
    asked.push({ of: at, what: 'getOwners()', answer: `${owners} addresses` });
    return { alone: threshold === 1n, says: `${short(at)}, a multisig: ${threshold} of ${owners} keys` };
  }
  for (const name of ['getMinDelay', 'delay']) {
    const delay = await ask(ctx, at, name, asked);
    if (delay !== undefined && delay < 10n ** 9n)
      return { alone: false, says: `${short(at)}, a timelock ${delay ? `with a delay of ${since(Number(delay))}` : 'without a delay'}` };
  }
  if (depth < 2) {
    const next = asAddress(await ask(ctx, at, 'owner', asked));
    if (next && next !== at) {
      const behind = await who(ctx, next, asked, depth + 1);
      return { alone: behind.alone, says: `${short(at)}, a contract that belongs to ${behind.says}` };
    }
  }
  return { alone: false, says: `${short(at)}, a contract` };
}

async function owner(ctx: Ctx): Promise<Reading | undefined> {
  for (const name of ['owner', 'governance', 'gov', 'governor', 'admin', 'getOwner']) {
    if (!has(ctx, name)) continue;
    const asked: Asked = [];
    const v = await ask(ctx, ctx.self, name, asked);
    if (v === undefined) continue;
    const at = asAddress(v);
    asked[0].answer = address(v);
    if (!at) return { id: 'OWNER', level: 'ok', says: `Nobody owns it: ${name}() is the zero address.`, asked };
    const w = await who(ctx, at, asked);
    const powers = guarded(ctx, name);
    return {
      id: 'OWNER',
      level: w.alone ? 'note' : 'ok',
      says: `The ${name === 'getOwner' ? 'owner' : name} is ${w.says}.${powers.length ? ` It can call ${powers.slice(0, 5).join(', ')}${powers.length > 5 ? ` and ${powers.length - 5} more` : ''}.` : ''}`,
      asked,
    };
  }
  return undefined;
}

/** Functions that only the owner may call, by the names of the check. */
function guarded(ctx: Ctx, name: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const check = new RegExp(`\\b(${name}|_${name}|only${name}|_check${name})\\b`, 'i');
  for (const b of ctx.bases)
    for (const fn of b.nodes as Node[]) {
      if (fn.nodeType !== 'FunctionDefinition' || !fn.body || fn.kind !== 'function' || !isPublic(fn) || seen.has(fn.name)) continue;
      seen.add(fn.name);
      if (['view', 'pure'].includes(fn.stateMutability) || /^(transferOwnership|renounceOwnership|acceptOwnership)$/.test(fn.name)) continue;
      const scopes = expand(fn, ctx.reader.byId, ctx.nodeText, ctx.bases);
      const names = `${(fn.modifiers ?? []).map((m: Node) => m.modifierName?.name).join(' ')} ${scopes
        .flatMap((s) =>
          collect(s.body, (n) => {
            if (n.nodeType !== 'Identifier' || !check.test(n.name)) return false;
            // withdraw(shares, receiver, owner): that owner is whoever holds the shares.
            const d = ctx.reader.byId.get(n.referencedDeclaration);
            return !!d?.stateVariable || d?.nodeType === 'FunctionDefinition';
          }),
        )
        .map((n) => n.name)
        .join(' ')}`;
      if (check.test(names) && !openToAnyone({ byId: ctx.reader.byId, nodeText: ctx.nodeText }, scopes)) out.add(`${fn.name}()`);
    }
  return [...out];
}

const ADMIN = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103n;

async function upgrade(ctx: Ctx, vault: Deployed): Promise<Reading | undefined> {
  const asked: Asked = [];
  const code = await ctx.chain.code(ctx.self);
  if (!vault.proxy) {
    // Code that hands over to other code (diamonds, some libraries) can change without a proxy.
    if (ctx.bases.some((b) => calls(b).some((c) => calleeName(c) === 'delegatecall'))) return undefined;
    if ((await ctx.chain.slot(ctx.self, BEACON)) || (await ctx.chain.slot(ctx.self, ADMIN))) return undefined;
    return {
      id: 'UPGRADE',
      level: 'ok',
      says: 'The code at this address cannot be replaced.',
      asked: [{ of: ctx.self, what: 'proxy slots (ERC-1967)', answer: 'empty' }],
    };
  }
  if (/^0x363d3d373d3d3d363d(73|6f|70|71|72)/.test(code) || code.startsWith('0x3d602d80600a3d3981f3'))
    return {
      id: 'UPGRADE',
      level: 'ok',
      says: `It is a fixed copy of ${short(vault.address)} (ERC-1167). The code cannot be replaced.`,
      asked: [{ of: ctx.self, what: 'code', answer: `${code.slice(0, 22)}…` }],
    };
  const admin = asAddress(await ctx.chain.slot(ctx.self, ADMIN));
  if (admin) {
    asked.push({ of: ctx.self, what: 'admin slot (ERC-1967)', answer: admin });
    const w = await who(ctx, admin, asked);
    return { id: 'UPGRADE', level: w.alone ? 'note' : 'ok', says: `The code can be replaced by ${w.says}.`, asked };
  }
  const beacon = asAddress(await ctx.chain.slot(ctx.self, BEACON));
  if (beacon) {
    asked.push({ of: ctx.self, what: 'beacon slot (ERC-1967)', answer: beacon });
    const w = await who(ctx, beacon, asked);
    return { id: 'UPGRADE', level: w.alone ? 'note' : 'ok', says: `The code comes from a beacon and can be replaced there: ${w.says}.`, asked };
  }
  // The code decides itself who may replace it (UUPS).
  const unknown: Reading = {
    id: 'UPGRADE',
    level: 'note',
    says: 'The code can be replaced. Who can do it was not found.',
    asked: [{ of: ctx.self, what: 'implementation', answer: vault.address }],
  };
  const own = effective(ctx.bases, 'upgradeToAndCall') ?? effective(ctx.bases, 'upgradeTo');
  if (!own) return unknown;
  const check = effective(ctx.bases, '_authorizeUpgrade') ?? own;
  const text = expand(check, ctx.reader.byId, ctx.nodeText, ctx.bases)
    .map((s) => ctx.nodeText(s.of))
    .join('\n');
  const role = /\bonlyRole\((\w+)\)|_checkRole\((\w+)/.exec(ctx.nodeText(check));
  if (role) {
    asked.push({ of: ctx.self, what: '_authorizeUpgrade', answer: `asks for ${role[1] ?? role[2]}` });
    return { id: 'UPGRADE', level: 'ok', says: `The code can be replaced by whoever has ${role[1] ?? role[2]}.`, asked };
  }
  if (!/owner/i.test(text) || !has(ctx, 'owner')) return unknown;
  const at = asAddress(await ask(ctx, ctx.self, 'owner', asked));
  if (!at) return unknown;
  asked[0].answer = at;
  const w = await who(ctx, at, asked);
  return { id: 'UPGRADE', level: w.alone ? 'note' : 'ok', says: `The code can be replaced by the owner, ${w.says}.`, asked };
}

async function paused(ctx: Ctx): Promise<Reading | undefined> {
  const asked: Asked = [];
  if (!has(ctx, 'paused') || !(await ask(ctx, ctx.self, 'paused', asked))) return undefined;
  return { id: 'PAUSED', level: 'note', says: 'It is paused right now.', asked };
}

/** For the terminal. */
export function settingsText(s: Settings, all = false): string {
  const when = new Date(s.time * 1000).toISOString().replace('T', ' ').slice(0, 16);
  const mark: Record<Level, string> = { risk: 'RISK', note: 'note', ok: 'ok  ' };
  const lines = s.readings.map(
    (r) => `  ${mark[r.level]}  ${r.says}${all || r.level === 'risk' ? `\n${r.asked.map((a) => `          ${a.of} ${a.what}: ${a.answer}`).join('\n')}` : ''}`,
  );
  return `Settings, read at block ${s.block} (${when} UTC)\n${lines.join('\n') || '  nothing could be read'}\n`;
}
