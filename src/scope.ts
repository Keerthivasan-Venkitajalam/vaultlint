// Following a function into everything that runs with it.
import { collect, referencedIds, typeOf, type Node } from './ast';

/**
 * A body that runs as part of a function. `names` maps the body's parameter
 * names to the caller's argument text, `alias` maps its parameter ids to the
 * analysed function's own declarations they are bound to.
 */
export interface Scope {
  body: Node;
  names: Map<string, string>;
  alias: Map<number, number>;
  /** The function or modifier the body belongs to. */
  of: Node;
  /** What the caller passed for each parameter, by parameter id, and where it said so. */
  given: Map<number, { node: Node; scope: Scope }>;
}

const MAX_DEPTH = 6;

export const params = (fn: Node): Node[] => fn.parameters?.parameters ?? [];
export const isPublic = (fn: Node) => fn.visibility === 'public' || fn.visibility === 'external';
export const calls = (n: Node) => collect(n, (x) => x.nodeType === 'FunctionCall' && x.kind !== 'typeConversion');
export const calleeOf = (c: Node): Node | undefined => (c.expression?.nodeType === 'FunctionCallOptions' ? c.expression.expression : c.expression);
export const calleeName = (c: Node): string => calleeOf(c)?.memberName ?? calleeOf(c)?.name ?? '';

const signature = (fn: Node) =>
  `${fn.name}(${params(fn)
    .map((p) => typeOf(p).replace(/ (memory|calldata|storage.*)$/, ''))
    .join(',')})`;

/** Which override of a function runs in a contract whose bases are `bases` (most derived first). */
export function dispatch(bases: Node[], fn: Node): Node {
  if (fn.nodeType !== 'FunctionDefinition' || fn.visibility === 'private' || !bases.some((b) => b.id === fn.scope)) return fn;
  const want = signature(fn);
  for (const b of bases) for (const f of b.nodes as Node[]) if (f.nodeType === 'FunctionDefinition' && f.body && signature(f) === want) return f;
  return fn;
}

/** The function in effect with this name and these parameter types. */
export function effective(bases: Node[], name: string, types?: string[]): Node | undefined {
  for (const b of bases)
    for (const f of b.nodes as Node[])
      if (
        f.nodeType === 'FunctionDefinition' &&
        f.body &&
        f.name === name &&
        (!types ||
          params(f)
            .map((p) => typeOf(p))
            .join() === types.join())
      )
        return f;
  return undefined;
}

/**
 * The function's own body, its modifiers, and every function it calls that runs in the same
 * contract: internal and public ones, overrides, `super` calls and library functions, with the
 * caller's arguments bound to their parameters.
 */
export function expand(fn: Node, byId: Map<number, Node>, nodeText: (n: Node) => string, bases: Node[] = []): Scope[] {
  const root: Scope = { body: fn.body, names: new Map(), alias: new Map(), of: fn, given: new Map() };
  const out = [root];
  const seen = new Set<string>();
  const enter = (callee: Node | undefined, args: Node[], parent: Scope, depth: number) => {
    if (!callee?.body || depth > MAX_DEPTH) return;
    const key = `${callee.id}|${args.map((a) => bound(parent, nodeText(a))).join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    const names = new Map<string, string>();
    const alias = new Map<number, number>();
    const given: Scope['given'] = new Map();
    params(callee).forEach((p, i) => {
      const a = args[i];
      if (!a) return;
      given.set(p.id, { node: a, scope: parent });
      names.set(p.name, bound(parent, nodeText(a)));
      for (const id of referencedIds(a)) alias.set(p.id, parent.alias.get(id) ?? id);
    });
    const scope: Scope = { body: callee.body, names, alias, of: callee, given };
    out.push(scope);
    scan(scope, depth + 1);
  };
  const scan = (scope: Scope, depth: number) => {
    for (const c of calls(scope.body)) {
      const callee = calleeOf(c);
      const d = byId.get(callee?.referencedDeclaration);
      if (!callee || d?.nodeType !== 'FunctionDefinition') continue;
      const args = (c.arguments ?? []) as Node[];
      if (callee.nodeType === 'Identifier') enter(dispatch(bases, d), args, scope, depth);
      else if (callee.nodeType === 'MemberAccess') {
        const receiver = typeOf(callee.expression);
        // `super.f()`, `Base.f()` and `Library.f()` name the function that runs; `x.f()` can be an attached library function.
        if (/^type\((library|contract)/.test(receiver)) enter(d, args, scope, depth);
        else if (byId.get(d.scope)?.contractKind === 'library') enter(d, [callee.expression, ...args], scope, depth);
      }
    }
  };
  for (const m of fn.modifiers ?? []) {
    const d = byId.get(m.modifierName?.referencedDeclaration);
    if (d?.nodeType === 'ModifierDefinition') enter(d, m.arguments ?? [], root, 1);
  }
  scan(root, 1);
  return out;
}

/** Text of a node with a scope's parameter names replaced by the caller's arguments. */
export const bound = (scope: Scope, t: string) => {
  if (!scope.names.size || !t) return t;
  // All names at once, so an argument that contains another parameter's name is not replaced twice.
  return t.replace(/[A-Za-z_$][\w$]*/g, (w, at: number) => (t[at - 1] === '.' ? w : (scope.names.get(w) ?? w)));
};

/** True if `id` is the declaration `target`, directly or through a helper's parameter binding. */
export const refersTo = (scopes: Scope[], id: number, target: number) => id === target || scopes.some((s) => s.alias.get(id) === target);
