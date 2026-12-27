// Builds build/site: the website, the engine it checks deployed vaults with, and the playground.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { bundle } from './build-playground.mjs';

const out = 'build/site';
// Emptied, not removed: a local web server may be standing in it.
mkdirSync(out, { recursive: true });
for (const f of readdirSync(out)) rmSync(join(out, f), { recursive: true, force: true });
cpSync('site', out, { recursive: true, filter: (f) => !/\.ts$|try\.html$/.test(f) });
// The film: with a voice when there is one.
const film = ['promo/film/vaultlint.mp4', 'promo/film/vaultlint-no-voice.mp4'].find((f) => existsSync(f));
cpSync(film, join(out, 'film.mp4'));
cpSync('promo/film/poster.jpg', join(out, 'film.jpg'));
cpSync('promo/film/vaultlint.vtt', join(out, 'film.vtt'));
mkdirSync(join(out, 'playground'), { recursive: true });
cpSync('build/playground.html', join(out, 'playground/index.html'));

// One file the browser can keep: the compiler, then the rules. Loaded when someone checks an address, not before.
const solc = readFileSync(join(dirname(createRequire(import.meta.url).resolve('solc/package.json')), 'soljson.js'), 'utf8');
const engine = await bundle('site/engine.ts', {});
writeFileSync(join(out, 'engine.js'), `${solc}\n${engine}`);
writeFileSync(join(out, '.nojekyll'), '');
console.log(`${out}  engine.js ${((solc.length + engine.length) / 1048576).toFixed(1)} MB`);
