// A baseline is the list of findings a team has already seen. They are left out of reports, so that
// only new ones fail the build. An entry names the code, not the line number, so it survives edits
// elsewhere in the file, and comes back when the flagged line itself changes.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Finding } from './detectors';
import { isFile } from './project';

export const BASELINE = 'vaultlint-baseline.json';

export interface Known {
  id: string;
  rule: string;
  file: string;
  /** "Vault.totalAssets" */
  where: string;
  code: string;
  /** Written by people: why this one is accepted. Kept when the file is written again. */
  reason?: string;
}

const lineOf = (source: string | undefined, line: number) => (source?.split(/\r?\n/)[line - 1] ?? '').trim().replace(/\s+/g, ' ');
const whereOf = (f: Finding) => `${f.contract}${f.function ? `.${f.function}` : ''}`;

/** Gives every finding a name that stays the same while the flagged code does. */
export function identify<F extends Finding>(findings: F[], sources: Record<string, string>): Array<F & { id: string }> {
  const seen = new Map<string, number>();
  return findings.map((f) => {
    const what = [f.rule, f.file, whereOf(f), lineOf(sources[f.file], f.line)].join('\n');
    const n = (seen.get(what) ?? 0) + 1;
    seen.set(what, n);
    return {
      ...f,
      id: createHash('sha256')
        .update(n > 1 ? `${what}\n${n}` : what)
        .digest('hex')
        .slice(0, 16),
    };
  });
}

export function readBaseline(path: string): Known[] {
  if (!isFile(path)) return [];
  let known: unknown;
  try {
    known = JSON.parse(readFileSync(path, 'utf8')).findings;
  } catch (e) {
    throw new Error(`${path}: not valid JSON (${(e as Error).message}). Write it again with --write-baseline.`);
  }
  if (!Array.isArray(known) || known.some((k) => typeof k?.id !== 'string'))
    throw new Error(`${path} is not a vaultlint baseline. Write it again with --write-baseline.`);
  return known;
}

/** Saves `findings` as known. Entries for files that were not checked this time are kept. */
export function writeBaseline(path: string, findings: Array<Finding & { id: string }>, sources: Record<string, string>, checked: string[]): number {
  const before = readBaseline(path);
  const looked = new Set(checked);
  const now: Known[] = findings.map((f) => {
    const reason = before.find((k) => k.id === f.id)?.reason;
    return { id: f.id, rule: f.rule, file: f.file, where: whereOf(f), code: lineOf(sources[f.file], f.line), ...(reason ? { reason } : {}) };
  });
  const all = [...now, ...before.filter((k) => !looked.has(k.file) && !now.some((n) => n.id === k.id))];
  all.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0) || (a.id < b.id ? -1 : 1));
  writeFileSync(path, `${JSON.stringify({ version: 1, findings: all }, null, 2)}\n`);
  return now.length;
}

/** What is new, how many were known, and which entries no longer match anything in the files that were checked. */
export function compare<F extends Finding & { id: string }>(known: Known[], findings: F[], checked: string[]): { fresh: F[]; known: number; gone: Known[] } {
  const ids = new Set(known.map((k) => k.id));
  const here = new Set(findings.map((f) => f.id));
  const looked = new Set(checked);
  const fresh = findings.filter((f) => !ids.has(f.id));
  return { fresh, known: findings.length - fresh.length, gone: known.filter((k) => !here.has(k.id) && looked.has(k.file)) };
}
