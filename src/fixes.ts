import type { Finding } from './detectors';

/** At `line` (1-based), remove `remove` lines and put `insert` in their place (`remove: 0` inserts before `line`). */
export interface Edit {
  line: number;
  remove: number;
  insert: string[];
}

/** A concrete patch for one finding. Offered only where the repair is mechanical and safe to apply as is. */
export interface Fix {
  description: string;
  edits: Edit[];
}

/** Rules that can carry a suggested fix. The others need a design decision (where a guard goes, which request to consume, …). */
export const FIXABLE = ['4626-ROUNDING', '4626-OFFSET', 'FHE-ALLOW-THIS', 'FHE-HANDLE-AUTH', '7540-AUTH'] as const;

const indentOf = (s: string) => /^\s*/.exec(s)![0];
const code = (s: string) => s.replace(/\/\/.*$/, '').trimEnd();

/** The line that opens the body that starts at `from` (a function or contract header may span lines). */
function bodyOpen(lines: string[], from: number): number | undefined {
  for (let i = from - 1; i < Math.min(lines.length, from + 7); i++) if (code(lines[i]).endsWith('{')) return i + 1;
  return undefined;
}

/** Indentation for a line inserted at the top of the body opened on line `open`. */
function bodyIndent(lines: string[], open: number, header: number): string {
  const next = lines.slice(open).find((l) => l.trim() && l.trim() !== '}');
  const base = indentOf(lines[header - 1]);
  return next && indentOf(next).length > base.length ? indentOf(next) : `${base}    `;
}

export function suggestFix(f: Finding, source: string): Fix | undefined {
  const lines = source.split(/\r?\n/);
  const at = lines[f.line - 1];
  if (at === undefined) return undefined;
  switch (f.rule) {
    case '4626-ROUNDING': {
      const m = /uses (Math\.Rounding\.\w+); EIP-4626 requires rounding (up|down)/.exec(f.message);
      if (!m || !at.includes(m[1])) return undefined;
      const want = m[2] === 'up' ? 'Math.Rounding.Ceil' : 'Math.Rounding.Floor';
      return { description: `Round ${m[2]}, against the user: use ${want}.`, edits: [{ line: f.line, remove: 1, insert: [at.replace(m[1], want)] }] };
    }
    case 'FHE-ALLOW-THIS': {
      const name = /^"([^"]+)"/.exec(f.message)?.[1];
      if (!name || !code(at).endsWith(';')) return undefined;
      return {
        description: `Let the contract keep using the new ciphertext: FHE.allowThis(${name}).`,
        edits: [{ line: f.line + 1, remove: 0, insert: [`${indentOf(at)}FHE.allowThis(${name});`] }],
      };
    }
    case 'FHE-HANDLE-AUTH': {
      const name = /^Parameter "(\w+)"/.exec(f.message)?.[1];
      const open = bodyOpen(lines, f.line);
      if (!name || !open) return undefined;
      return {
        description: `Reject handles the caller may not use: require FHE.isSenderAllowed(${name}). Better still, take an externalEuint input with a proof and call FHE.fromExternal.`,
        edits: [{ line: open + 1, remove: 0, insert: [`${bodyIndent(lines, open, f.line)}require(FHE.isSenderAllowed(${name}), "handle not allowed");`] }],
      };
    }
    case '7540-AUTH': {
      const name = /acts for "(\w+)"/.exec(f.message)?.[1];
      const open = bodyOpen(lines, f.line);
      // Only where the contract keeps operators in an `isOperator` mapping, as ERC-7540 describes.
      if (!name || !open || !/mapping\s*\([^;]*\)\s*(?:public\s+|internal\s+|private\s+)?isOperator\b/.test(source)) return undefined;
      return {
        description: `Only ${name} or an approved operator may act for ${name}.`,
        edits: [
          {
            line: open + 1,
            remove: 0,
            insert: [`${bodyIndent(lines, open, f.line)}require(${name} == msg.sender || isOperator[${name}][msg.sender], "not operator");`],
          },
        ],
      };
    }
    case '4626-OFFSET': {
      const open = bodyOpen(lines, f.line);
      if (!open || !/^\s*(abstract\s+)?contract\b/.test(at)) return undefined;
      const ind = bodyIndent(lines, open, f.line);
      return {
        description:
          "Add virtual shares (OpenZeppelin's inflation-attack mitigation). A larger offset makes the attack costlier; pick one for your asset's decimals.",
        edits: [
          {
            line: open + 1,
            remove: 0,
            insert: [
              `${ind}/// Virtual shares: make the first-depositor inflation attack unprofitable.`,
              `${ind}function _decimalsOffset() internal pure override returns (uint8) {`,
              `${ind}    return 6;`,
              `${ind}}`,
              '',
            ],
          },
        ],
      };
    }
    default:
      return undefined;
  }
}

/** Applies fixes to one file's source. Edits are applied bottom-up so line numbers stay valid; duplicates are skipped. */
export function applyFixes(source: string, fixes: Fix[]): { source: string; applied: number } {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const seen = new Set<string>();
  const edits = fixes
    .flatMap((f) => f.edits)
    .filter((e) => {
      const k = JSON.stringify(e);
      return !seen.has(k) && seen.add(k);
    })
    .sort((a, b) => b.line - a.line || b.remove - a.remove);
  for (const e of edits) lines.splice(e.line - 1, e.remove, ...e.insert);
  return { source: lines.join(eol), applied: edits.length };
}
