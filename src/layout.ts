// Where a contract keeps its state variables, worked out from the syntax tree by Solidity's rules
// (https://docs.soliditylang.org/en/latest/internals/layout_in_storage.html). The compiler can print
// this itself, but only since 0.5.13 and not for structs that are reached through a hashed slot.
import type { Node } from './ast';

export interface Place {
  slot: bigint;
  /** Bytes from the low end of the slot. */
  offset: number;
  /** The type of what is kept there, as the source declares it. */
  type: Node;
}
export interface Variable extends Place {
  name: string;
  declaration: Node;
}

interface Size {
  /** Bytes, for values that can share a slot. */
  bytes: number;
  /** Whole slots, for everything else. */
  slots?: bigint;
}

export const definitionOf = (type: Node, byId: Map<number, Node>): Node | undefined =>
  type.nodeType === 'UserDefinedTypeName' ? byId.get(type.referencedDeclaration ?? type.pathNode?.referencedDeclaration) : undefined;

export function sizeOf(type: Node, byId: Map<number, Node>): Size {
  if (type.nodeType === 'ElementaryTypeName') {
    const [, kind, width] = /^(uint|int|bytes|address|bool|string|u?fixed|byte)(\d*)/.exec(type.name) ?? [];
    if (kind === 'address') return { bytes: 20 };
    if (kind === 'bool' || kind === 'byte') return { bytes: 1 };
    if (kind === 'uint' || kind === 'int') return { bytes: width ? Number(width) / 8 : 32 };
    if (kind === 'bytes' && width) return { bytes: Number(width) };
    return { bytes: 32, slots: 1n }; // string, bytes
  }
  if (type.nodeType === 'ArrayTypeName') {
    if (!type.length) return { bytes: 32, slots: 1n };
    const length = lengthOf(type, byId);
    const each = sizeOf(type.baseType, byId);
    if (each.slots !== undefined) return { bytes: 32, slots: each.slots * length };
    const perSlot = BigInt(Math.floor(32 / each.bytes));
    return { bytes: 32, slots: (length + perSlot - 1n) / perSlot };
  }
  if (type.nodeType === 'FunctionTypeName') return { bytes: type.visibility === 'external' ? 24 : 8 };
  const d = definitionOf(type, byId);
  if (d?.nodeType === 'ContractDefinition') return { bytes: 20 };
  if (d?.nodeType === 'EnumDefinition') return { bytes: d.members.length > 256 ? 2 : 1 };
  if (d?.nodeType === 'UserDefinedValueTypeDefinition') return sizeOf(d.underlyingType, byId);
  if (d?.nodeType === 'StructDefinition') return { bytes: 32, slots: lay(d.members, byId).end };
  return { bytes: 32, slots: 1n }; // mappings
}

/** The length of a fixed array: a number, or a constant that is one. */
export function lengthOf(type: Node, byId: Map<number, Node>): bigint {
  const said = /\[(\d+)\](?!.*\])/.exec(type.typeDescriptions?.typeString ?? '');
  if (said) return BigInt(said[1]);
  const n = type.length?.nodeType === 'Identifier' ? byId.get(type.length.referencedDeclaration)?.value : type.length;
  return BigInt(n?.value ?? 1);
}

/** Declarations placed one after the other, from the start of a slot. */
export function lay(declarations: Node[], byId: Map<number, Node>, start = 0n): { variables: Variable[]; end: bigint } {
  let slot = start;
  let offset = 0;
  const variables: Variable[] = [];
  for (const d of declarations) {
    const type = d.typeName as Node;
    const size = sizeOf(type, byId);
    if (offset && (size.slots !== undefined || offset + size.bytes > 32)) {
      slot++;
      offset = 0;
    }
    variables.push({ name: d.name, declaration: d, slot, offset, type });
    if (size.slots !== undefined) slot += size.slots;
    else offset += size.bytes;
  }
  return { variables, end: offset ? slot + 1n : slot };
}

/** Every state variable of a contract. `bases` are most derived first, as solc lists them. */
export function layoutOf(bases: Node[], byId: Map<number, Node>): Variable[] {
  const kept = [...bases]
    .reverse()
    .flatMap((b) => b.nodes as Node[])
    .filter(
      (v) =>
        v.nodeType === 'VariableDeclaration' &&
        v.stateVariable &&
        !v.constant &&
        v.mutability !== 'constant' &&
        v.mutability !== 'immutable' &&
        v.mutability !== 'transient',
    );
  // `contract C layout at 0x…` (0.8.29)
  const base = bases[0]?.storageLayout?.baseSlotExpression?.value;
  return lay(kept, byId, base ? BigInt(base) : 0n).variables.filter((v) => v.declaration.storageLocation !== 'transient');
}
