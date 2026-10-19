// Helpers over solc's compact JSON AST.

export type Node = { nodeType: string; id: number; src: string; [k: string]: any };

/** Visits every AST node depth-first, passing the chain of ancestors. */
export function walk(node: any, visit: (n: Node, parents: Node[]) => void, parents: Node[] = []): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const c of node) walk(c, visit, parents);
    return;
  }
  if (typeof node.nodeType === 'string') visit(node as Node, parents);
  const next = typeof node.nodeType === 'string' ? [...parents, node as Node] : parents;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'typeDescriptions' || k === 'documentation') continue;
    if (v && typeof v === 'object') walk(v, visit, next);
  }
}

export function collect(node: any, pred: (n: Node) => boolean): Node[] {
  const out: Node[] = [];
  walk(node, (n) => pred(n) && out.push(n));
  return out;
}

export const typeOf = (n: Node | undefined): string => n?.typeDescriptions?.typeString ?? '';

/** fhEVM encrypted handle types (euint64, ebool, eaddress…), not the external input types. */
export const isEncrypted = (t: string) => /^(euint\d+|ebool|eaddress|ebytes\d+)$/.test(t);

export const offsetOf = (n: Node) => Number(n.src.split(':')[0]);

/** Source text of a node. */
export function text(content: string, n: Node): string {
  const [start, len] = n.src.split(':').map(Number);
  return content.slice(start, start + len);
}

/** The state variable an lvalue/expression ultimately refers to (through indexing and member access). */
export function rootDeclaration(n: Node | undefined): number | undefined {
  while (n) {
    if (n.nodeType === 'Identifier') return n.referencedDeclaration;
    if (n.nodeType === 'IndexAccess') n = n.baseExpression;
    else if (n.nodeType === 'MemberAccess') n = n.expression;
    else return undefined;
  }
  return undefined;
}

/** Identifiers referenced anywhere inside a node. */
export function referencedIds(n: Node): Set<number> {
  const ids = new Set<number>();
  walk(n, (x) => {
    if (x.nodeType === 'Identifier' && typeof x.referencedDeclaration === 'number') ids.add(x.referencedDeclaration);
  });
  return ids;
}
