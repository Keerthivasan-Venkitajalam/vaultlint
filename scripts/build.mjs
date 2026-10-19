// Bundles the CLI into dist/cli.mjs. solc stays an ordinary dependency (it
// ships the 9 MB compiler as its own file); everything else is inlined.
import { chmodSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.mjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  external: ['solc'],
  define: { __VERSION__: JSON.stringify(version) },
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info',
});
chmodSync('dist/cli.mjs', 0o755);
