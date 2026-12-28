import { RULES, type Finding } from './detectors';
import { explainMarkdown } from './explain';

const SECURITY_SEVERITY = { critical: '9.5', high: '8.0', medium: '5.5', low: '3.0' };
const SARIF_LEVEL = { critical: 'error', high: 'error', medium: 'warning', low: 'note' } as const;

const COLOR = { critical: '1;31', high: '31', medium: '33', low: '36' };
const ORDER = ['critical', 'high', 'medium', 'low'] as const;
const place = (f: Finding) => `${f.contract}${f.function ? `.${f.function}` : ''}`;
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

export interface TextOptions {
  /** Source text per file, to show the line that is meant. */
  sources?: Record<string, string>;
  color?: boolean;
}

export function toText(findings: Finding[], { sources = {}, color = false }: TextOptions = {}): string {
  const paint = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  if (!findings.length) return 'No findings.\n';
  const blocks = findings.map((f) => {
    const line = sources[f.file]
      ?.split(/\r?\n/)
      [f.line - 1]?.replace(/\p{Cc}+/gu, ' ')
      .trim();
    return [
      `${paint(COLOR[f.severity], f.severity.toUpperCase().padEnd(8))} ${paint('1', f.rule)}`,
      `         ${f.file}:${f.line}  ${place(f)}`,
      ...(line ? [paint('2', `         > ${line.length > 140 ? `${line.slice(0, 139)}…` : line}`)] : []),
      `         ${f.message}`,
      ...(f.fix ? [`         fix: ${f.fix.description} (vaultlint audit --fix applies it)`] : []),
    ].join('\n');
  });
  const counts = ORDER.map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(', ');
  return `${blocks.join('\n\n')}\n\n${plural(findings.length, 'finding')} (${counts})\n`;
}

/** One line per finding, in the shape compilers use: for editors' problem lists, and for grep. */
export const toCompact = (findings: Finding[]): string =>
  findings.map((f) => `${f.file}:${f.line}: ${f.severity}: ${f.rule}: ${f.message.replace(/\s+/g, ' ')}\n`).join('');

/** GitHub's workflow commands: notes on the lines of a pull request, without any extra permission. */
export function toGithub(findings: Finding[]): string {
  const value = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = (s: string) => value(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  const LEVEL = { critical: 'error', high: 'error', medium: 'warning', low: 'notice' };
  const help = new Map(RULES.map((r) => [r.id, r.help]));
  return findings
    .map(
      (f) =>
        `::${LEVEL[f.severity]} file=${property(f.file)},line=${f.line},title=${property(`${f.rule} (${f.severity})`)}::${value(`${f.message}\n\n${help.get(f.rule) ?? ''}`.trim())}\n`,
    )
    .join('');
}

const md = (s: string) => s.replace(/[|\\`*_<>[\]]/g, (c) => `\\${c}`);
// Inside a code span only backticks and table pipes need care.
const code = (s: string) => `\`${s.replace(/`/g, "'").replace(/\|/g, '\\|')}\``;

/** A Markdown summary, for GitHub job summaries and pull request comments. */
export function toMarkdown(findings: Finding[], files: string[]): string {
  const order = ['critical', 'high', 'medium', 'low'] as const;
  const counts = order.map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(' · ');
  if (!findings.length) return `### vaultlint: no findings\n\n${RULES.length} rules checked in ${files.length} file${files.length === 1 ? '' : 's'}.\n`;
  const rows = [...findings]
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line)
    .map(
      (f) =>
        `| ${f.severity} | ${code(f.rule)} | ${code(`${f.file}:${f.line}`)} | ${md(`${f.contract}${f.function ? `.${f.function}` : ''}`)} | ${md(f.message)}${f.fix ? ' **Fix available.**' : ''} |`,
    );
  return [
    `### vaultlint: ${findings.length} finding${findings.length === 1 ? '' : 's'}`,
    '',
    counts,
    '',
    '| Severity | Rule | Location | Where | What |',
    '|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

export function toJson(findings: Finding[], notChecked: Array<{ files: string[]; message: string }> = []): string {
  return JSON.stringify({ findings, notChecked }, null, 2);
}

/** SARIF 2.1.0, for GitHub code scanning and IDEs. */
export function toSarif(findings: Array<Finding & { id?: string }>, toolVersion = '0.1.0'): string {
  const used = new Set(findings.map((f) => f.rule));
  return JSON.stringify(
    {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'vaultlint',
              version: toolVersion,
              informationUri: 'https://github.com/Keerthivasan-Venkitajalam/vaultlint',
              rules: RULES.filter((r) => used.has(r.id)).map((r) => ({
                id: r.id,
                shortDescription: { text: r.title },
                fullDescription: { text: r.help },
                helpUri: 'https://github.com/Keerthivasan-Venkitajalam/vaultlint#rules',
                help: { text: r.help, markdown: explainMarkdown(r.id) },
                defaultConfiguration: { level: SARIF_LEVEL[r.severity] },
                properties: { tags: ['security', 'solidity'], 'security-severity': SECURITY_SEVERITY[r.severity] },
              })),
            },
          },
          results: findings.map((f) => ({
            ruleId: f.rule,
            level: SARIF_LEVEL[f.severity],
            message: { text: f.message },
            // Keeps an alert the same alert when code above it moves.
            ...(f.id ? { partialFingerprints: { 'vaultlint/v1': f.id } } : {}),
            locations: [{ physicalLocation: { artifactLocation: { uri: f.file }, region: { startLine: f.line } } }],
            ...(f.fix
              ? {
                  fixes: [
                    {
                      description: { text: f.fix.description },
                      artifactChanges: [
                        {
                          artifactLocation: { uri: f.file },
                          replacements: f.fix.edits.map((e) => ({
                            // Whole lines: from the start of `line` to the start of the line after the removed ones.
                            deletedRegion: { startLine: e.line, startColumn: 1, endLine: e.line + e.remove, endColumn: 1 },
                            insertedContent: { text: e.insert.map((l) => `${l}\n`).join('') },
                          })),
                        },
                      ],
                    },
                  ],
                }
              : {}),
          })),
        },
      ],
    },
    null,
    2,
  );
}
