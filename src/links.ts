// Where calls to other contracts go when only the source is at hand: `IStrategy(strategy).value()`
// can be followed if the source says who the strategy is. follow.ts asks the chain instead.
import { collect, typeOf, type Node } from './ast';
import { calleeOf, isPublic, params, type Links, type Target } from './scope';

/** Stand-ins that projects keep next to the real thing. */
export const PRETEND = /mock|test|dummy|fake|harness|example/i;

const plain = (n: Node | undefined): Node | undefined => {
  while (n?.nodeType === 'FunctionCall' && n.kind === 'typeConversion') n = n.arguments?.[0];
  return n;
};

/** The function in a contract that answers a call to `asked`. */
export function answering(bases: Node[], asked: Node | undefined, same: (a: Node, b: Node) => boolean): Node | undefined {
  if (asked?.nodeType !== 'FunctionDefinition') return undefined;
  for (const b of bases)
    for (const f of b.nodes as Node[]) if (f.nodeType === 'FunctionDefinition' && f.body && f.name === asked.name && isPublic(f) && same(f, asked)) return f;
  return undefined;
}

export function linksFromSource(byId: Map<number, Node>, own: (n: Node) => boolean): Links {
  const contracts = [...byId.values()].filter((n) => n.nodeType === 'ContractDefinition');
  const basesOf = (c: Node) => (c.linearizedBaseContracts as number[]).map((id) => byId.get(id)).filter(Boolean) as Node[];
  const sameTypes = (a: Node, b: Node) =>
    params(a)
      .map((p) => typeOf(p).replace(/^(contract|address).*/, 'address'))
      .join() ===
    params(b)
      .map((p) => typeOf(p).replace(/^(contract|address).*/, 'address'))
      .join();
  /** `feed = new Feed()`, wherever it is written. */
  const made = new Map<number, Node[]>();
  for (const c of contracts)
    for (const n of collect(c, (x) => x.nodeType === 'Assignment' || (x.nodeType === 'VariableDeclaration' && x.stateVariable && !!x.value))) {
      const to = n.nodeType === 'Assignment' ? (n.leftHandSide?.nodeType === 'Identifier' ? n.leftHandSide.referencedDeclaration : undefined) : n.id;
      const from = plain(n.nodeType === 'Assignment' ? n.rightHandSide : n.value);
      const type = from?.nodeType === 'FunctionCall' && from.expression?.nodeType === 'NewExpression' ? from.expression.typeName : undefined;
      const contract = type && byId.get(type.referencedDeclaration ?? type.pathNode?.referencedDeclaration);
      if (to !== undefined && contract?.nodeType === 'ContractDefinition') made.set(to, [...(made.get(to) ?? []), contract]);
    }
  const known = new Map<number, Target[]>();
  return (call) => {
    const before = known.get(call.id);
    if (before) return before;
    const callee = calleeOf(call);
    const asked = byId.get(callee?.referencedDeclaration);
    const targets: Target[] = [];
    known.set(call.id, targets);
    if (callee?.nodeType !== 'MemberAccess' || asked?.nodeType !== 'FunctionDefinition' || !/^contract /.test(typeOf(callee.expression))) return targets;
    const receiver = plain(callee.expression);
    const add = (c: Node) => {
      const bases = basesOf(c);
      const fn = answering(bases, asked, sameTypes);
      if (fn) targets.push({ name: c.name, bases, fn });
    };
    for (const c of made.get(receiver?.nodeType === 'Identifier' ? receiver.referencedDeclaration : -1) ?? []) add(c);
    if (targets.length) return targets;
    const type = byId.get(asked.scope);
    if (!type || type.contractKind === 'library') return targets;
    // `Strategy strategy;` names the contract itself; an interface is followed when only one contract here is one.
    const candidates = asked.body
      ? [type]
      : contracts.filter((c) => c.contractKind === 'contract' && !c.abstract && own(c) && !PRETEND.test(c.name) && c.linearizedBaseContracts.includes(type.id));
    if (candidates.length === 1) add(candidates[0]);
    return targets;
  };
}
