// Bundles the CLI into dist/cli.mjs. solc stays an ordinary dependency (it
// ships the 9 MB compiler as its own file); everything else is inlined.
import { createHash } from 'node:crypto';
import { chmodSync, readdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
// Names this exact build: results kept from an earlier one, with other rules, are not used again.
const sources = createHash('sha256').update(version);
for (const f of readdirSync('src').sort()) sources.update(f).update(readFileSync(`src/${f}`));
const id = sources.digest('hex').slice(0, 16);

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.mjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  external: ['solc'],
  define: { __VERSION__: JSON.stringify(version), __BUILD__: JSON.stringify(id) },
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info',
});
chmodSync('dist/cli.mjs', 0o755);
