import { RULES, type Finding } from './detectors';

const SECURITY_SEVERITY = { critical: '9.5', high: '8.0', medium: '5.5', low: '3.0' };
const SARIF_LEVEL = { critical: 'error', high: 'error', medium: 'warning', low: 'note' } as const;

export function toText(findings: Finding[]): string {
  if (!findings.length) return 'No findings.\n';
  const lines = findings.map(
    (f) =>
      `${f.severity.toUpperCase().padEnd(8)} ${f.rule}\n         ${f.file}:${f.line}  ${f.contract}${f.function ? `.${f.function}` : ''}\n         ${f.message}${
        f.fix ? `\n         fix: ${f.fix.description} (vaultlint audit --fix applies it)` : ''
      }`,
  );
  const counts = (['critical', 'high', 'medium', 'low'] as const).map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(', ');
  return `${lines.join('\n\n')}\n\n${findings.length} findings (${counts})\n`;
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

export function toJson(findings: Finding[]): string {
  return JSON.stringify({ findings }, null, 2);
}

/** SARIF 2.1.0, for GitHub code scanning and IDEs. */
export function toSarif(findings: Finding[], toolVersion = '0.1.0'): string {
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
                help: { text: r.help },
                defaultConfiguration: { level: SARIF_LEVEL[r.severity] },
                properties: { tags: ['security', 'solidity'], 'security-severity': SECURITY_SEVERITY[r.severity] },
              })),
            },
          },
          results: findings.map((f) => ({
            ruleId: f.rule,
            level: SARIF_LEVEL[f.severity],
            message: { text: f.message },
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
