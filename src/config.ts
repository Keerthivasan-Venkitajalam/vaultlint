// vaultlint.json: what a team has agreed on, kept in the repository.
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { RULES, type Finding, type Severity } from './detectors';
import { closest, SEVERITIES } from './explain';
import { matches, posix } from './files';
import { isDir, isFile } from './project';

export const CONFIG = 'vaultlint.json';

type RuleSetting = Severity | 'off';

export interface Config {
  /** The folder the file is in. Its paths are relative to this. */
  dir: string;
  files?: string[];
  exclude: string[];
  failOn?: Severity | 'none';
  report?: Severity;
  rules: Record<string, RuleSetting>;
  overrides: Array<{ files: string[]; rules: Record<string, RuleSetting> }>;
  libs: string[];
  remappings: string[];
  baseline?: string;
}

const KEYS = ['$schema', 'files', 'exclude', 'failOn', 'report', 'rules', 'overrides', 'libs', 'remappings', 'baseline'];

const quoted = (list: readonly string[]) => list.map((s) => `"${s}"`).join(', ');

/** Checks everything, because a rule name with a typo would otherwise be a rule that is silently on. */
export function parseConfig(text: string, path: string): Config {
  const fail = (what: string): never => {
    throw new Error(`${path}: ${what}`);
  };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail(`not valid JSON (${(e as Error).message})`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('expected an object, { … }');
  for (const k of Object.keys(raw)) {
    const near = closest(k, KEYS);
    if (!KEYS.includes(k)) fail(`there is no setting "${k}"${near ? `, did you mean "${near}"?` : `. There are ${quoted(KEYS.slice(1))}.`}`);
  }
  const list = (value: unknown, name: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) return fail(`"${name}" has to be a list of strings`);
    return value;
  };
  const severity = <T extends string>(value: unknown, name: string, also: T): Severity | T | undefined => {
    if (value === undefined || value === also || SEVERITIES.includes(value as Severity)) return value as Severity | T | undefined;
    return fail(`"${name}" is ${JSON.stringify(value)}, and has to be one of ${quoted([...SEVERITIES, also])}`);
  };
  const rules = (value: unknown, name: string): Record<string, RuleSetting> => {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(`"${name}" has to be an object, such as { "4626-OFFSET": "off" }`);
    for (const [id, setting] of Object.entries(value)) {
      const near = closest(id);
      if (!RULES.some((r) => r.id === id)) fail(`${name}: there is no rule "${id}"${near ? `, did you mean "${near}"?` : '. vaultlint rules lists them.'}`);
      severity(setting, `${name}.${id}`, 'off');
    }
    return value as Record<string, RuleSetting>;
  };
  if (raw.overrides !== undefined && !Array.isArray(raw.overrides)) fail('"overrides" has to be a list');
  const report = severity(raw.report, 'report', 'low');
  return {
    dir: dirname(path),
    files: raw.files === undefined ? undefined : list(raw.files, 'files'),
    exclude: list(raw.exclude, 'exclude'),
    failOn: severity(raw.failOn, 'failOn', 'none'),
    report,
    rules: rules(raw.rules, 'rules'),
    overrides: ((raw.overrides ?? []) as Array<Record<string, unknown>>).map((o, i) => {
      const files = list(o?.files, `overrides[${i}].files`);
      if (!files.length) fail(`overrides[${i}] needs "files", such as ["src/legacy/**"]`);
      return { files, rules: rules(o.rules, `overrides[${i}].rules`) };
    }),
    libs: list(raw.libs, 'libs'),
    remappings: list(raw.remappings, 'remappings'),
    baseline: raw.baseline === undefined ? undefined : (list([raw.baseline], 'baseline')[0] as string),
  };
}

/** The nearest vaultlint.json at or above `root`, up to the top of the repository. */
export function findConfig(root: string): Config | undefined {
  for (let at = resolve(root); ; at = dirname(at)) {
    const path = join(at, CONFIG);
    if (isFile(path)) return parseConfig(readFileSync(path, 'utf8'), path);
    if (isDir(join(at, '.git')) || isFile(join(at, '.git')) || dirname(at) === at) return undefined;
  }
}

/** `finding` as the team wants it: with another severity, or not at all. `root` is what the finding's path is relative to. */
export function applyRules<F extends Finding>(config: Config | undefined, root: string, findings: F[]): F[] {
  if (!config) return findings;
  return findings.flatMap((f) => {
    const path = posix(relative(config.dir, resolve(root, f.file)));
    let setting: RuleSetting | undefined = config.rules[f.rule];
    for (const o of config.overrides) if (o.rules[f.rule] && matches(o.files, path)) setting = o.rules[f.rule];
    if (setting === 'off') return [];
    return [setting ? { ...f, severity: setting } : f];
  });
}
