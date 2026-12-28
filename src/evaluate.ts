// What an expression is worth right now, in a contract that is deployed: `IStrategy(strategies[i])`
// is an address one can look up. Constants come from the source, state variables from storage or their
// getter, and the answers of other contracts from asking them. Whatever cannot be known is left open:
// an empty list, never a guess.
import { collect, typeOf, type Node } from './ast';
import { word, type Chain } from './chain';
import { keccak, keccakWords, selector, words } from './keccak';
import { definitionOf, layoutOf, lay, lengthOf, sizeOf, type Place, type Variable } from './layout';
import { calleeOf, child, dispatch, params, type Scope } from './scope';

export interface Reader {
  chain: Chain;
  byId: Map<number, Node>;
}

/** Thrown when an expression depends on a loop counter: the caller then tries its values one by one. */
class Loop {
  constructor(
    readonly id: number,
    readonly count: number,
  ) {}
}
type Counters = Map<number, bigint>;

const MAX_DEPTH = 24;
const MAX_ROUNDS = 16;
const WORD = (1n << 256n) - 1n;

/** Every value an expression takes, one for each turn of the loops around it. */
export async function evaluate(r: Reader, e: Node, s: Scope): Promise<bigint[]> {
  const out = new Set<bigint>();
  const open: Counters[] = [new Map()];
  for (let tries = 0; open.length && tries < 40; tries++) {
    const counters = open.shift()!;
    try {
      const v = await value(r, e, s, counters, 0);
      if (v !== undefined) out.add(v);
    } catch (x) {
      if (!(x instanceof Loop)) throw x;
      for (let i = 0; i < x.count; i++) open.push(new Map([...counters, [x.id, BigInt(i)]]));
    }
  }
  return [...out];
}

/** The arguments of a call, evaluated together, so that `quote(tokens[i], amounts[i])` stays in step. */
export async function evaluateCall(r: Reader, c: Node, s: Scope): Promise<Array<{ to: string; data: string; args: bigint[] }>> {
  const callee = calleeOf(c)!;
  const target = r.byId.get(callee.referencedDeclaration);
  const id = target && selectorOf(target, r.byId);
  if (!id) return [];
  const out = new Map<string, { to: string; data: string; args: bigint[] }>();
  const open: Counters[] = [new Map()];
  for (let tries = 0; open.length && tries < 40; tries++) {
    const counters = open.shift()!;
    try {
      const to = await value(r, callee.expression, s, counters, 0);
      const args = await all(r, c.arguments ?? [], s, counters, 0);
      if (!to || !args) continue;
      const data = id + words(...args);
      out.set(`${to}${data}`, { to: address(to), data, args });
    } catch (x) {
      if (!(x instanceof Loop)) throw x;
      for (let i = 0; i < x.count; i++) open.push(new Map([...counters, [x.id, BigInt(i)]]));
    }
  }
  return [...out.values()];
}

export const address = (v: bigint) => `0x${(v & ((1n << 160n) - 1n)).toString(16).padStart(40, '0')}`;

/** How a type is written in a signature; undefined for structs, which need more than their name. */
function canonical(type: Node, byId: Map<number, Node>): string | undefined {
  if (type.nodeType === 'ElementaryTypeName') return type.name.replace(/^(uint|int)$/, '$1256').replace(/^address payable$/, 'address');
  if (type.nodeType === 'ArrayTypeName') {
    const each = canonical(type.baseType, byId);
    return each && `${each}[${type.length ? lengthOf(type, byId) : ''}]`;
  }
  const d = definitionOf(type, byId);
  if (d?.nodeType === 'ContractDefinition') return 'address';
  if (d?.nodeType === 'EnumDefinition') return 'uint8';
  if (d?.nodeType === 'UserDefinedValueTypeDefinition') return canonical(d.underlyingType, byId);
  if (d?.nodeType === 'StructDefinition') {
    const members = (d.members as Node[]).map((m) => canonical(m.typeName, byId));
    return members.every(Boolean) ? `(${members.join(',')})` : undefined;
  }
  return undefined;
}

/** The first four bytes of a call to a function, or to the getter of a public variable. */
export function selectorOf(d: Node, byId: Map<number, Node>): string | undefined {
  if (d.functionSelector) return `0x${d.functionSelector}`; // solc says it since 0.5.17
  const types: Array<string | undefined> = [];
  if (d.nodeType === 'FunctionDefinition') for (const p of params(d)) types.push(canonical(p.typeName, byId));
  else if (d.nodeType === 'VariableDeclaration' && d.stateVariable)
    for (let t = d.typeName as Node | undefined; t; ) {
      if (t.nodeType === 'Mapping') types.push(canonical(t.keyType, byId));
      else if (t.nodeType === 'ArrayTypeName') types.push('uint256');
      else break;
      t = t.valueType ?? t.baseType;
    }
  else return undefined;
  return types.every(Boolean) ? selector(`${d.name}(${types.join(',')})`) : undefined;
}

async function all(r: Reader, list: Node[], s: Scope, k: Counters, depth: number): Promise<bigint[] | undefined> {
  const out: bigint[] = [];
  for (const e of list) {
    const v = await value(r, e, s, k, depth);
    if (v === undefined) return undefined;
    out.push(v);
  }
  return out;
}

async function value(r: Reader, e: Node | undefined, s: Scope, k: Counters, depth: number): Promise<bigint | undefined> {
  if (!e || depth > MAX_DEPTH) return undefined;
  const next = (x: Node | undefined, scope = s) => value(r, x, scope, k, depth + 1);
  switch (e.nodeType) {
    case 'Literal': {
      if (e.kind === 'bool') return e.value === 'true' ? 1n : 0n;
      if (/^0x[0-9a-fA-F]+$/.test(e.value ?? '')) return BigInt(e.value);
      const said = /^int_const (-?\d+)$/.exec(typeOf(e));
      return said ? BigInt(said[1]) : undefined;
    }
    case 'TupleExpression':
      return e.components?.length === 1 ? next(e.components[0]) : undefined;
    case 'Conditional': {
      const c = await next(e.condition);
      return c === undefined ? undefined : next(c ? e.trueExpression : e.falseExpression);
    }
    case 'UnaryOperation': {
      const v = await next(e.subExpression);
      if (v === undefined) return undefined;
      return e.operator === '!' ? BigInt(v === 0n) : e.operator === '~' ? ~v & WORD : e.operator === '-' ? -v : undefined;
    }
    case 'BinaryOperation':
      return arithmetic(e.operator, await next(e.leftExpression), await next(e.rightExpression));
    case 'Identifier': {
      if (e.name === 'this') return s.self === undefined ? undefined : BigInt(s.self);
      const given = s.given.get(e.referencedDeclaration);
      if (given) return next(given.node, given.scope);
      const d = r.byId.get(e.referencedDeclaration);
      if (d?.nodeType !== 'VariableDeclaration') return undefined;
      return d.stateVariable || d.constant ? variable(r, d, s, k, depth) : local(r, d, s, k, depth);
    }
    case 'MemberAccess': {
      const from = typeOf(e.expression);
      if (from === 'msg') {
        // Whoever called: known only when that is a contract we came through.
        let caller: Scope | undefined = s;
        while (caller && caller.self === s.self) caller = caller.from?.scope;
        return e.memberName === 'sender' && caller?.self ? BigInt(caller.self) : undefined;
      }
      if (from === 'block') return e.memberName === 'timestamp' ? BigInt(r.chain.time) : e.memberName === 'number' ? BigInt(r.chain.block) : undefined;
      const d = r.byId.get(e.referencedDeclaration);
      if (d?.nodeType === 'EnumValue') {
        const members = [...r.byId.values()].find((x) => x.nodeType === 'EnumDefinition' && x.members.includes(d))?.members as Node[] | undefined;
        return members && BigInt(members.indexOf(d));
      }
      if (d?.nodeType === 'VariableDeclaration' && d.constant) return next(d.value);
      const encoded = await cursor(r, e.memberName === 'length' ? e.expression : e, s, k, depth);
      if (encoded) return e.memberName === 'length' ? encoded.length : encoded.word;
      const place = await locate(r, e.memberName === 'length' ? e.expression : e, s, k, depth);
      if (!place) return undefined;
      if (e.memberName === 'length')
        return place.type.nodeType !== 'ArrayTypeName' ? undefined : place.type.length ? lengthOf(place.type, r.byId) : r.chain.slot(s.self!, place.slot);
      return load(r, place, s);
    }
    case 'IndexAccess': {
      const encoded = await cursor(r, e, s, k, depth);
      if (encoded) return encoded.word;
      const place = await locate(r, e, s, k, depth);
      return place && load(r, place, s);
    }
    case 'FunctionCall':
      return call(r, e, s, k, depth);
    default:
      return undefined;
  }
}

function arithmetic(op: string, a: bigint | undefined, b: bigint | undefined): bigint | undefined {
  if (a === undefined || b === undefined) return undefined;
  if ((op === '/' || op === '%') && b === 0n) return undefined;
  const of: Record<string, () => bigint | boolean> = {
    '+': () => a + b,
    '-': () => a - b,
    '*': () => a * b,
    '/': () => a / b,
    '%': () => a % b,
    '**': () => (b < 256n ? a ** b : 0n),
    '&': () => a & b,
    '|': () => a | b,
    '==': () => a === b,
    '!=': () => a !== b,
    '<': () => a < b,
    '>': () => a > b,
    '<=': () => a <= b,
    '>=': () => a >= b,
    '&&': () => !!a && !!b,
    '||': () => !!a || !!b,
  };
  const v = of[op]?.();
  return v === undefined ? undefined : BigInt(v);
}

/** A constant, an immutable or something in storage. */
async function variable(r: Reader, d: Node, s: Scope, k: Counters, depth: number): Promise<bigint | undefined> {
  if (d.constant) return value(r, d.value, s, k, depth + 1);
  if (!s.self) return undefined;
  if (d.mutability !== 'immutable') {
    const kept = await locateVariable(r, d, s);
    return kept && load(r, kept, s);
  }
  // An immutable is part of the code. Its own getter knows it, or a function that does nothing but return it.
  const own = d.visibility === 'public' ? selectorOf(d, r.byId) : undefined;
  const getter =
    own ??
    s.bases
      .flatMap((b) => b.nodes as Node[])
      .filter((f) => f.nodeType === 'FunctionDefinition' && f.body && ['public', 'external'].includes(f.visibility) && !params(f).length)
      .filter((f) => {
        const [only, ...rest] = f.body.statements as Node[];
        let back = only?.nodeType === 'Return' && !rest.length ? (only.expression as Node | undefined) : undefined;
        while (back?.nodeType === 'FunctionCall' && back.kind === 'typeConversion') back = back.arguments[0];
        return back?.nodeType === 'Identifier' && back.referencedDeclaration === d.id && dispatch(s.bases, f) === f;
      })
      .map((f) => selectorOf(f, r.byId))[0];
  return getter ? word(await r.chain.call(s.self, getter)) : undefined;
}

const layouts = new WeakMap<Node, Variable[]>();
async function locateVariable(r: Reader, d: Node, s: Scope): Promise<Place | undefined> {
  let layout = layouts.get(s.bases[0]);
  if (!layout) {
    layout = layoutOf(s.bases, r.byId);
    layouts.set(s.bases[0], layout);
  }
  return layout.find((v) => v.declaration.id === d.id);
}

async function load(r: Reader, p: Place, s: Scope): Promise<bigint | undefined> {
  const size = sizeOf(p.type, r.byId);
  if (size.slots !== undefined || !s.self) return undefined;
  return ((await r.chain.slot(s.self, p.slot)) >> BigInt(8 * p.offset)) & ((1n << BigInt(8 * size.bytes)) - 1n);
}

/** Where a local variable gets its value: its declaration, or the only assignment to it. */
function origin(d: Node, s: Scope): { from: Node; nth: number; of: number } | undefined {
  const found: Array<{ from: Node; nth: number; of: number }> = [];
  for (const n of collect(s.body, (x) => x.nodeType === 'VariableDeclarationStatement' || (x.nodeType === 'Assignment' && x.operator === '='))) {
    const declared = n.nodeType === 'VariableDeclarationStatement';
    const names = (
      declared ? n.declarations : n.leftHandSide?.nodeType === 'TupleExpression' ? n.leftHandSide.components : [n.leftHandSide]
    ) as Array<Node | null>;
    const nth = names.findIndex((x) => (declared ? x?.id === d.id : x?.nodeType === 'Identifier' && x.referencedDeclaration === d.id));
    const from = (declared ? n.initialValue : n.rightHandSide) as Node | undefined;
    if (nth >= 0 && from) found.push({ from, nth, of: names.length });
  }
  return found.length === 1 ? found[0] : undefined;
}

async function local(r: Reader, d: Node, s: Scope, k: Counters, depth: number): Promise<bigint | undefined> {
  const turn = k.get(d.id);
  if (turn !== undefined) return turn;
  const loop = collect(s.body, (n) => n.nodeType === 'ForStatement').find((f) => f.initializationExpression?.declarations?.some((x: Node) => x?.id === d.id));
  if (loop) {
    const c = loop.condition as Node | undefined;
    const most = c?.nodeType === 'BinaryOperation' && ['<', '!=', '<='].includes(c.operator) ? await value(r, c.rightExpression, s, k, depth + 1) : undefined;
    throw new Loop(d.id, Math.min(MAX_ROUNDS, Number((most ?? BigInt(MAX_ROUNDS)) + (c?.operator === '<=' ? 1n : 0n))));
  }
  const o = origin(d, s);
  if (!o) return undefined;
  if (o.of === 1) return value(r, o.from, s, k, depth + 1);
  if (o.from.nodeType === 'TupleExpression') return value(r, o.from.components[o.nth], s, k, depth + 1);
  return (await returned(r, o.from, s, k, depth, o.nth))?.word;
}

// ---------- storage ----------

async function locate(r: Reader, e: Node | undefined, s: Scope, k: Counters, depth: number): Promise<Place | undefined> {
  if (!e || depth > MAX_DEPTH || !s.self) return undefined;
  if (e.nodeType === 'Identifier') {
    const given = s.given.get(e.referencedDeclaration);
    if (given) return given.scope.self === s.self ? locate(r, given.node, given.scope, k, depth + 1) : undefined;
    const d = r.byId.get(e.referencedDeclaration);
    if (d?.nodeType !== 'VariableDeclaration' || d.constant || d.mutability === 'immutable') return undefined;
    if (d.stateVariable) return locateVariable(r, d, s);
    if (d.storageLocation !== 'storage') return undefined;
    const o = origin(d, s);
    return o?.of === 1 ? locate(r, o.from, s, k, depth + 1) : undefined;
  }
  if (e.nodeType === 'MemberAccess') {
    const base = await locate(r, e.expression, s, k, depth + 1);
    const struct = base && definitionOf(base.type, r.byId);
    if (struct?.nodeType !== 'StructDefinition') return undefined;
    return lay(struct.members, r.byId, base!.slot).variables.find((v) => v.name === e.memberName);
  }
  if (e.nodeType === 'IndexAccess') {
    const base = await locate(r, e.baseExpression, s, k, depth + 1);
    if (!base) return undefined;
    const index = await value(r, e.indexExpression, s, k, depth + 1);
    if (index === undefined) return undefined;
    if (base.type.nodeType === 'Mapping') return { slot: keccakWords(index, base.slot), offset: 0, type: base.type.valueType };
    if (base.type.nodeType !== 'ArrayTypeName') return undefined;
    const length = base.type.length ? lengthOf(base.type, r.byId) : await r.chain.slot(s.self, base.slot);
    if (index >= length) return undefined;
    const start = base.type.length ? base.slot : keccakWords(base.slot);
    const each = sizeOf(base.type.baseType, r.byId);
    if (each.slots !== undefined) return { slot: start + index * each.slots, offset: 0, type: base.type.baseType };
    const perSlot = BigInt(Math.floor(32 / each.bytes));
    return { slot: start + index / perSlot, offset: Number(index % perSlot) * each.bytes, type: base.type.baseType };
  }
  if (e.nodeType === 'FunctionCall') {
    const d = r.byId.get(calleeOf(e)?.referencedDeclaration);
    if (!d?.body) return undefined;
    const back = d.returnParameters?.parameters?.[0] as Node | undefined;
    if (back?.storageLocation !== 'storage') return undefined;
    const inner = child(s, d, e, e.arguments ?? []);
    // `assembly { $.slot := LOCATION }`: storage in a namespace of its own (ERC-7201 and diamonds).
    for (const block of collect(d.body, (n) => n.nodeType === 'InlineAssembly'))
      for (const a of block.AST?.statements ?? []) {
        if (a.nodeType !== 'YulAssignment' || !/^[\w$]+[._]slot$/.test(a.variableNames?.[0]?.name ?? '')) continue;
        const at = a.value?.nodeType === 'YulLiteral' ? BigInt(a.value.value) : await valueOfReference(r, block, a.value, inner, k, depth);
        if (at !== undefined) return { slot: at, offset: 0, type: back.typeName };
      }
    const [only, ...more] = collect(d.body, (n) => n.nodeType === 'Return');
    return only?.expression && !more.length ? locate(r, only.expression, inner, k, depth + 1) : undefined;
  }
  return undefined;
}

/** A name used inside an assembly block: a constant, or a local that holds one. */
async function valueOfReference(r: Reader, block: Node, name: Node, s: Scope, k: Counters, depth: number): Promise<bigint | undefined> {
  const ref = (block.externalReferences as Array<{ src: string; declaration: number }> | undefined)?.find((x) => x.src === name?.src);
  const d = ref && r.byId.get(ref.declaration);
  if (!d) return undefined;
  return d.constant ? value(r, d.value, s, k, depth + 1) : local(r, d, s, k, depth + 1);
}

// ---------- calls ----------

async function call(r: Reader, e: Node, s: Scope, k: Counters, depth: number): Promise<bigint | undefined> {
  const args = (e.arguments ?? []) as Node[];
  if (e.kind === 'typeConversion') {
    const v = await value(r, args[0], s, k, depth + 1);
    const width = /^(?:uint|address|contract)(\d*)/.exec(typeOf(e));
    return v === undefined || !width ? v : v & ((1n << BigInt(/^(address|contract)/.test(typeOf(e)) ? 160 : Number(width[1] || 256))) - 1n);
  }
  const callee = calleeOf(e);
  if (callee?.nodeType === 'Identifier' && callee.name === 'keccak256' && callee.referencedDeclaration < 0) {
    const what = args[0];
    if (what?.nodeType === 'Literal' && typeof what.value === 'string') return keccak(new TextEncoder().encode(what.value));
    if (what?.nodeType === 'FunctionCall' && calleeOf(what)?.memberName === 'encode') {
      const list = await all(r, what.arguments ?? [], s, k, depth + 1);
      return list && keccakWords(...list);
    }
    if (what?.nodeType === 'FunctionCall' && what.kind === 'typeConversion' && what.arguments?.[0]?.nodeType === 'Literal')
      return keccak(new TextEncoder().encode(what.arguments[0].value ?? ''));
    return undefined;
  }
  const outside = await returned(r, e, s, k, depth);
  if (outside) return outside.word;
  // Something internal: follow it to what it returns.
  const d = internalTarget(r, callee, s);
  if (!d) return undefined;
  const attached = callee?.nodeType === 'MemberAccess' && !/^type\(/.test(typeOf(callee.expression)) && r.byId.get(d.scope)?.contractKind === 'library';
  const inner = child(s, d, e, attached ? [callee!.expression, ...args] : args);
  return outcome(r, d, inner, k, depth);
}

function internalTarget(r: Reader, callee: Node | undefined, s: Scope): Node | undefined {
  const d = r.byId.get(callee?.referencedDeclaration);
  if (d?.nodeType !== 'FunctionDefinition') return undefined;
  const runs = callee?.nodeType === 'Identifier' ? dispatch(s.bases, d) : d;
  return runs.body ? runs : undefined;
}

/** The value a function returns, when its statements leave no doubt about it. */
async function outcome(r: Reader, d: Node, s: Scope, k: Counters, depth: number): Promise<bigint | undefined> {
  for (const st of (d.body.statements ?? []) as Node[]) {
    if (st.nodeType === 'Return') return value(r, st.expression, s, k, depth + 1);
    const back = collect(st, (n) => n.nodeType === 'Return');
    if (!back.length) continue;
    if (st.nodeType !== 'IfStatement' || st.falseBody || back.length > 1) return undefined;
    const c = await value(r, st.condition, s, k, depth + 1);
    if (c === undefined) return undefined;
    if (c) return value(r, back[0].expression, s, k, depth + 1);
  }
  const named = d.returnParameters?.parameters?.[0] as Node | undefined;
  return named?.name ? local(r, named, s, k, depth + 1) : undefined;
}

// ---------- what other contracts answer ----------

/** A position in the answer of a call: `base` is where the enclosing tuple starts, `at` the word itself. */
interface Cursor {
  data: string;
  type: Node;
  base: number;
  at: number;
  word: bigint | undefined;
  /** For arrays. */
  length?: bigint;
}

/** Words a type takes in the fixed part of an answer, and whether its content is elsewhere. */
function head(type: Node, byId: Map<number, Node>): { size: number; dynamic: boolean } {
  if (type.nodeType === 'ElementaryTypeName') return { size: 1, dynamic: /^(string|bytes)$/.test(type.name) };
  if (type.nodeType === 'ArrayTypeName') {
    const each = head(type.baseType, byId);
    return !type.length || each.dynamic ? { size: 1, dynamic: true } : { size: each.size * Number(lengthOf(type, byId)), dynamic: false };
  }
  const d = definitionOf(type, byId);
  if (d?.nodeType !== 'StructDefinition') return { size: 1, dynamic: false };
  const members = (d.members as Node[]).map((m) => head(m.typeName, byId));
  return members.some((m) => m.dynamic) ? { size: 1, dynamic: true } : { size: members.reduce((n, m) => n + m.size, 0), dynamic: false };
}

function stand(data: string, type: Node, base: number, at: number, byId: Map<number, Node>): Cursor {
  const c: Cursor = { data, type, base, at, word: word(data, at) };
  if (type.nodeType === 'ArrayTypeName') c.length = type.length ? lengthOf(type, byId) : word(data, base + Number((c.word ?? 0n) / 32n));
  return c;
}

/** The n-th thing a call to another contract (or to this one's public functions) answers. */
async function returned(r: Reader, e: Node | undefined, s: Scope, k: Counters, depth: number, nth = 0): Promise<Cursor | undefined> {
  if (e?.nodeType !== 'FunctionCall' || e.kind !== 'functionCall') return undefined;
  const callee = calleeOf(e);
  let d = r.byId.get(callee?.referencedDeclaration);
  if (!d || !callee) return undefined;
  let to: bigint | undefined;
  if (callee.nodeType === 'MemberAccess' && /^contract /.test(typeOf(callee.expression))) to = await value(r, callee.expression, s, k, depth + 1);
  else {
    if (d.nodeType !== 'FunctionDefinition' || r.byId.get(d.scope)?.contractKind === 'library') return undefined;
    if (callee.nodeType === 'Identifier') d = dispatch(s.bases, d);
    else return undefined;
    if (!['public', 'external'].includes(d.visibility) || !s.self) return undefined;
    to = BigInt(s.self);
  }
  if (d.nodeType === 'FunctionDefinition' && !['view', 'pure'].includes(d.stateMutability)) return undefined;
  const id = selectorOf(d, r.byId);
  if (!to || !id) return undefined;
  const args = await all(r, e.arguments ?? [], s, k, depth + 1);
  if (!args) return undefined;
  const data = await r.chain.call(address(to), id + words(...args));
  if (!data) return undefined;
  let types: Node[] = (d.returnParameters?.parameters ?? []).map((p: Node) => p.typeName);
  if (d.nodeType === 'VariableDeclaration') {
    let t = d.typeName as Node;
    while (t.nodeType === 'Mapping' || (t.nodeType === 'ArrayTypeName' && args.length)) t = t.valueType ?? t.baseType;
    // The getter of a struct answers its fields one by one, without arrays and mappings.
    const struct = definitionOf(t, r.byId);
    types =
      struct?.nodeType === 'StructDefinition'
        ? (struct.members as Node[]).map((m) => m.typeName).filter((m) => !['Mapping', 'ArrayTypeName'].includes(m.nodeType))
        : [t];
  }
  if (!types[nth]) return undefined;
  const at = types.slice(0, nth).reduce((n, t) => n + head(t, r.byId).size, 0);
  return stand(data, types[nth], 0, at, r.byId);
}

/** Something in memory that came out of another contract's answer: a struct, an array, or a part of one. */
async function cursor(r: Reader, e: Node | undefined, s: Scope, k: Counters, depth: number): Promise<Cursor | undefined> {
  if (!e || depth > MAX_DEPTH) return undefined;
  if (e.nodeType === 'FunctionCall') return returned(r, e, s, k, depth);
  if (e.nodeType === 'Identifier') {
    const given = s.given.get(e.referencedDeclaration);
    if (given) return cursor(r, given.node, given.scope, k, depth + 1);
    const d = r.byId.get(e.referencedDeclaration);
    if (d?.nodeType !== 'VariableDeclaration' || d.stateVariable || d.storageLocation === 'storage') return undefined;
    const o = origin(d, s);
    return o && (o.of === 1 ? cursor(r, o.from, s, k, depth + 1) : returned(r, o.from, s, k, depth, o.nth));
  }
  if (e.nodeType !== 'MemberAccess' && e.nodeType !== 'IndexAccess') return undefined;
  const c = await cursor(r, e.nodeType === 'MemberAccess' ? e.expression : e.baseExpression, s, k, depth + 1);
  if (!c) return undefined;
  const start = head(c.type, r.byId).dynamic ? c.base + Number((c.word ?? 0n) / 32n) : c.at;
  if (e.nodeType === 'MemberAccess') {
    const members = definitionOf(c.type, r.byId)?.members as Node[] | undefined;
    const i = members?.findIndex((m) => m.name === e.memberName) ?? -1;
    if (!members || i < 0) return undefined;
    return stand(c.data, members[i].typeName, start, start + members.slice(0, i).reduce((n, m) => n + head(m.typeName, r.byId).size, 0), r.byId);
  }
  if (c.type.nodeType !== 'ArrayTypeName') return undefined;
  const index = await value(r, e.indexExpression, s, k, depth + 1);
  if (index === undefined || index >= (c.length ?? 0n)) return undefined;
  const first = c.type.length ? start : start + 1;
  return stand(c.data, c.type.baseType, first, first + Number(index) * head(c.type.baseType, r.byId).size, r.byId);
}
