// Builds build/playground.html: vaultlint with the real Solidity compiler in one page.
// No server and no network requests; host it anywhere or open it from disk.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));

// Every Solidity file of the two libraries the examples (and most vaults) import, and whatever
// those import from other packages in turn.
const libraries = {};
for (const pkg of ['@openzeppelin/contracts', '@fhevm/solidity'])
  for (const f of readdirSync(join('node_modules', pkg), { recursive: true, encoding: 'utf8' }))
    if (f.endsWith('.sol')) libraries[`${pkg}/${f.replaceAll('\\', '/')}`] = readFileSync(join('node_modules', pkg, f), 'utf8');
const unread = Object.values(libraries);
while (unread.length) {
  for (const [, path] of unread.pop().matchAll(/^\s*import\s[^;]*?"([^."][^"]*\.sol)"/gm)) {
    if (libraries[path]) continue;
    libraries[path] = readFileSync(join('node_modules', path), 'utf8');
    unread.push(libraries[path]);
  }
}

const example = (name, file) => ({ name, source: readFileSync(join('fixtures', file), 'utf8').replaceAll('\r\n', '\n') });
const examples = [
  example('ERC-4626 vaults, flawed and fixed', 'PlainVaults.sol'),
  example('Asynchronous vaults (ERC-7540)', 'AsyncVaults.sol'),
  example('Confidential vault (fhEVM), flawed', 'ConfidentialVaultFlawed.sol'),
  example('Confidential vault (fhEVM), fixed', 'ConfidentialVaultSafe.sol'),
  example('Vault share prices as oracles', 'VaultOracles.sol'),
];

// solc's wrapper can also download compilers and stream files; the playground does neither.
const unused = {
  name: 'unused-node-modules',
  setup(b) {
    b.onResolve({ filter: /^(memorystream|follow-redirects|fs|https?|path|os|child_process|command-exists|tmp)$/ }, (a) => ({
      path: a.path,
      namespace: 'unused',
    }));
    b.onLoad({ filter: /.*/, namespace: 'unused' }, () => ({ contents: 'module.exports = {};' }));
    b.onResolve({ filter: /^assert$/ }, () => ({ path: 'assert', namespace: 'assert' }));
    b.onLoad({ filter: /.*/, namespace: 'assert' }, () => ({
      contents: "module.exports = (ok, message) => { if (!ok) throw new Error(message ?? 'assertion failed'); };",
    }));
  },
};
export const bundle = async (entry, define) =>
  (
    await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      minify: true,
      format: 'iife',
      platform: 'browser',
      target: ['chrome111', 'firefox115', 'safari16.4'],
      define,
      plugins: [unused],
    })
  ).outputFiles[0].text;

const inline = (js, type) => {
  if (/<\/script|<!--/i.test(js)) throw new Error('a script would end its own tag');
  return `<script${type ? ` type="${type}"` : ''}>${js}</script>`;
};
const solc = readFileSync(join(dirname(require.resolve('solc/package.json')), 'soljson.js'), 'utf8');
const worker = await bundle('playground/worker.ts', { LIBRARIES: JSON.stringify(gzipSync(JSON.stringify(libraries), { level: 9 }).toString('base64')) });
const main = await bundle('playground/main.ts', { EXAMPLES: JSON.stringify(examples), VERSION: JSON.stringify(version) });

const page = readFileSync('playground/index.html', 'utf8')
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${readFileSync('playground/style.css', 'utf8')}</style>`)
  .replace('<!--SCRIPTS-->', () =>
    // The page's own script comes first, so it is usable while the browser reads the compiler.
    [inline(`document.addEventListener('DOMContentLoaded',()=>{${main}});`), inline(solc, 'text/worker'), inline(worker, 'text/worker')].join('\n'),
  );
mkdirSync('build', { recursive: true });
writeFileSync('build/playground.html', page);
console.log(`build/playground.html  ${(page.length / 1048576).toFixed(1)} MB, ${Object.keys(libraries).length} library files`);
