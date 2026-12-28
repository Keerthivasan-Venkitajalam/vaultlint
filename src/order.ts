// Rules about when things happen inside one call, and about what a signature covers. A guard against
// re-entering the same function helps with none of these.
import { collect, offsetOf, referencedIds, typeOf, type Node } from './ast';
import { calleeName, calleeOf, calls, params, type Scope } from './scope';
import { definitionOf } from './layout';
import { SENDER, resolved, type VaultCtx } from './vaults';

/** When something runs: the places of the calls that lead to it, then its own. */
const moment = (s: Scope, n: Node): number[] => (s.from ? [...moment(s.from.scope, s.from.call), offsetOf(n)] : [offsetOf(n)]);
const before = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i];
  return a.length < b.length;
};

const sendsEther = (c: Node) => c.expression?.nodeType === 'FunctionCallOptions' && (c.expression.names ?? []).includes('value') && calleeName(c) === 'call';

/**
 * The money goes out, whoever receives it gets to act, and only then does the vault look up how many
 * shares are left to burn (EFVault, August 2023: $286K). nonReentrant on withdraw() does not close
 * transfer(), which moves the shares out of reach in between.
 */
export function lateBurn(ctx: VaultCtx, fn: Node, scopes: Scope[]) {
  const given = new Set(
    params(fn)
      .filter((p) => typeOf(p) === 'address')
      .map((p) => p.name as string),
  );
  const theirs = (s: Scope, n: Node | undefined) => {
    const t = n ? resolved(ctx, s, n) : '';
    return SENDER.test(t) || given.has(t);
  };
  const ether = ctx.bases.some((b) => b.nodes.some((f: Node) => f.nodeType === 'FunctionDefinition' && ['receive', 'fallback'].includes(f.kind) && f.body));
  const locked = ['transfer', '_update', '_beforeTokenTransfer', '_transfer'].some((name) =>
    ctx.bases.some((b) => b.nodes.some((f: Node) => f.name === name && (f.modifiers ?? []).some((m: Node) => /reentran/i.test(m.modifierName?.name ?? '')))),
  );
  if (locked) return;
  const paid: number[][] = [];
  for (const s of scopes)
    for (const c of calls(s.body)) {
      const callee = calleeOf(c);
      const outward = callee?.nodeType === 'MemberAccess' && /^contract /.test(typeOf(callee.expression));
      const target = ctx.byId.get(callee?.referencedDeclaration);
      const hands = outward && ether && !['view', 'pure'].includes(target?.stateMutability) && (c.arguments ?? []).some((a: Node) => theirs(s, a));
      if (hands || (sendsEther(c) && !/^(0|1)$/.test(ctx.nodeText(c)))) paid.push(moment(s, c));
    }
  if (!paid.length) return;
  for (const s of scopes) {
    // Their share balance, read again after that.
    const reads = calls(s.body).filter(
      (c) =>
        calleeName(c) === 'balanceOf' && calleeOf(c)?.nodeType === 'Identifier' && theirs(s, c.arguments?.[0]) && paid.some((p) => before(p, moment(s, c))),
    );
    for (const read of reads) {
      const into = collect(s.body, (n) => n.nodeType === 'Assignment' || n.nodeType === 'VariableDeclarationStatement').find(
        (n) => collect(n.rightHandSide ?? n.initialValue ?? null, (x) => x === read).length,
      );
      if (!into) continue;
      const names = into.nodeType === 'Assignment' ? [...referencedIds(into.leftHandSide)] : (into.declarations ?? []).map((d: Node | null) => d?.id);
      const burns = calls(s.body).some(
        (c) =>
          /^_?burn/i.test(calleeName(c)) &&
          (c.arguments ?? []).some((a: Node) => [...referencedIds(a)].some((id) => names.includes(id))) &&
          offsetOf(c) > offsetOf(read),
      );
      if (!burns || !ctx.own(s.of)) continue;
      ctx.report(
        '4626-LATE-BURN',
        read,
        s.of,
        `${fn.name}() pays first, and only afterwards looks at how many shares the caller still has to burn. Whoever receives the money can move the shares to another account in between, and is paid for shares that stay alive.`,
      );
      return;
    }
  }
}

/**
 * New shares are counted, and after that the yield of the time before them is handed out per share
 * (TokenVault, June 2025). Whoever deposits and leaves in one transaction takes a part of it.
 */
export function lateYield(ctx: VaultCtx, fn: Node, scopes: Scope[]) {
  const stored = (n: Node | undefined) => {
    const d = n?.nodeType === 'Identifier' ? ctx.byId.get(n.referencedDeclaration) : undefined;
    return d?.stateVariable && /^uint/.test(typeOf(d)) ? d : undefined;
  };
  // Somebody's balance goes up, and with it a total.
  let counted: number[] | undefined;
  const totals = new Set<number>();
  const grows = (a: Node) =>
    a.operator === '+=' ||
    (a.operator === '=' &&
      collect(a.rightHandSide, (n) => (n.nodeType === 'BinaryOperation' && n.operator === '+') || (n.nodeType === 'FunctionCall' && calleeName(n) === 'add'))
        .length > 0);
  for (const s of scopes)
    for (const a of collect(s.body, (n) => n.nodeType === 'Assignment' && grows(n))) {
      const total = stored(a.leftHandSide);
      if (total) totals.add(total.id);
      const l = a.leftHandSide as Node;
      const kept = l?.nodeType === 'IndexAccess' ? ctx.byId.get(l.baseExpression?.referencedDeclaration) : undefined;
      if (!kept?.stateVariable || !/^mapping\(address => uint/.test(typeOf(kept)) || !/balance|share|stake|deposit/i.test(kept.name)) continue;
      const at = moment(s, a);
      if (!counted || before(at, counted)) counted = at;
    }
  if (!counted || !totals.size) return;
  const accruals: Array<{ s: Scope; a: Node; at: number[] }> = [];
  for (const s of scopes) {
    if (!/block\.(timestamp|number)|\bnow\b/.test(ctx.nodeText(s.body))) continue;
    for (const a of collect(s.body, (n) => n.nodeType === 'Assignment' && !!stored(n.leftHandSide))) {
      const divides = collect(
        a.rightHandSide,
        (n) =>
          (n.nodeType === 'BinaryOperation' && n.operator === '/' && [...referencedIds(n.rightExpression)].some((id) => totals.has(id))) ||
          (n.nodeType === 'FunctionCall' && calleeName(n) === 'div' && [...referencedIds(n.arguments?.[0] ?? n)].some((id) => totals.has(id))),
      );
      if (divides.length) accruals.push({ s, a, at: moment(s, a) });
    }
  }
  if (!accruals.length || accruals.some((x) => before(x.at, counted!)) || !ctx.own(accruals[0].s.of)) return;
  ctx.report(
    '4626-LATE-YIELD',
    accruals[0].a,
    accruals[0].s.of,
    `${fn.name}() counts the new shares first and hands out the yield of the time before them afterwards, so they get a part of it. A deposit that lasts one transaction can collect it.`,
  );
}

const SIGNER = /^(recover|tryRecover|ecrecover|isValidSignatureNow|isValidSignature|isValidERC1271SignatureNow)$/;
/** Parts of a message that are not expected in its own hash. */
const PROOF = /^(_?sig(nature)?s?|v|r|s|proof|permit\w*)$/i;

/**
 * A signature says who agreed, and only to what was hashed. When a struct is hashed in part, the rest
 * is written by whoever sends the transaction (Giddy, April 2026: $1.3M).
 */
export function signedInPart(ctx: VaultCtx, fn: Node, scopes: Scope[]) {
  if (!scopes.some((s) => calls(s.body).some((c) => SIGNER.test(calleeName(c))))) return;
  const structOf = (n: Node | undefined) => {
    const name = /^struct (\S+)/.exec(typeOf(n))?.[1];
    return name && !/\[/.test(typeOf(n)) ? name : undefined;
  };
  const fromCaller = new Set<string>();
  const visit = (type: Node | undefined) => {
    if (!type) return;
    if (type.nodeType === 'ArrayTypeName') {
      visit(type.baseType);
      return;
    }
    const d = definitionOf(type, ctx.byId);
    if (d?.nodeType !== 'StructDefinition' || fromCaller.has(d.canonicalName ?? d.name)) return;
    fromCaller.add(d.canonicalName ?? d.name);
    for (const m of d.members as Node[]) visit(m.typeName);
  };
  for (const p of params(fn)) visit(p.typeName);

  const hashed = new Map<string, Map<string, { s: Scope; at: Node }>>();
  const used = new Map<string, Set<string>>();
  const whole = new Set<string>();
  for (const s of scopes) {
    const packs = calls(s.body).filter((c) => /^(encode|encodePacked|keccak256)$/.test(calleeName(c)));
    const inside = new Set(
      packs.flatMap((c) => collect(c.arguments, (n) => n.nodeType === 'MemberAccess' || n.nodeType === 'Identifier' || n.nodeType === 'IndexAccess')),
    );
    // Handed over in one piece, the struct is covered.
    for (const c of packs) for (const a of c.arguments as Node[]) for (const [, name] of typeOf(a).matchAll(/struct (\S+?)(?=\[|\s|$)/g)) whole.add(name);
    for (const m of collect(s.body, (n) => n.nodeType === 'MemberAccess')) {
      const struct = structOf(m.expression);
      if (!struct || !fromCaller.has(struct) || PROOF.test(m.memberName)) continue;
      if (inside.has(m)) {
        if (!hashed.has(struct)) hashed.set(struct, new Map());
        hashed.get(struct)!.set(m.memberName, { s, at: m });
      } else if (/^(address|uint|contract)/.test(typeOf(m))) {
        if (!used.has(struct)) used.set(struct, new Set());
        used.get(struct)!.add(m.memberName);
      }
    }
  }
  for (const [struct, fields] of hashed) {
    if (whole.has(struct)) continue;
    const left = [...(used.get(struct) ?? [])].filter((f) => !fields.has(f));
    // One stray number may be meant to be free. An address that decides where things go is not.
    const definition = [...ctx.byId.values()].find((n) => n.nodeType === 'StructDefinition' && (n.canonicalName ?? n.name) === struct);
    const decides = left.filter((f) => /^(address|contract)/.test(typeOf((definition?.members as Node[] | undefined)?.find((m) => m.name === f))));
    if (!decides.length) continue;
    const [name, { s, at }] = [...fields][0];
    if (!ctx.own(s.of)) continue;
    ctx.report(
      '4626-SIGNED',
      at,
      s.of,
      `The signature covers ${struct.split('.').pop()}.${name} but not ${left.join(', ')}. Whoever sends the transaction can change those and keep the signature.`,
    );
    return;
  }
}
