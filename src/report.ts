import { RULES, type Finding } from './detectors';

const SECURITY_SEVERITY = { critical: '9.5', high: '8.0', medium: '5.5', low: '3.0' };
const SARIF_LEVEL = { critical: 'error', high: 'error', medium: 'warning', low: 'note' } as const;

export function toText(findings: Finding[]): string {
  if (!findings.length) return 'No findings.\n';
  const lines = findings.map(
    (f) =>
      `${f.severity.toUpperCase().padEnd(8)} ${f.rule}\n         ${f.file}:${f.line}  ${f.contract}${f.function ? `.${f.function}` : ''}\n         ${f.message}`,
  );
  const counts = (['critical', 'high', 'medium', 'low'] as const).map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(', ');
  return `${lines.join('\n\n')}\n\n${findings.length} findings (${counts})\n`;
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
              informationUri: 'https://github.com/',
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
          })),
        },
      ],
    },
    null,
    2,
  );
}
