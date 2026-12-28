// Makes the film.
//   node make.mjs                        all of it: the frames, the sound, and every cut
//   node make.mjs look <dir> <s> [s …]   single pictures at these seconds, to check
//   node make.mjs again <from> <to>      draws only these seconds again, then puts the film together
//   node make.mjs cut                    puts the film together from the frames that are there
//   node make.mjs card                   the picture for links (site/card.jpg), the poster and the GIF for the README
//   node make.mjs thumbnail              the still people see before they press play
//   node make.mjs voice                  lays the reading in voice/ over it (cues.mjs says which part goes where)
// Needs ffmpeg, Microsoft Edge, and: npm install in this folder.
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { END, FPS, film, SAYS } from './beats.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const work = join(root, 'build/film');
const [what = 'all', ...rest] = process.argv.slice(2);
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
const total = Math.round(END * FPS);
// The best copy of every cut stays in build/film, for uploading. The repository and the website get a lighter one.
const silent = join(work, 'vaultlint-silent.mp4');
const light = join(work, 'light.mp4');
const sound = join(work, 'sound.wav');
mkdirSync(join(work, 'frames'), { recursive: true });

/** Opens Edge with this repository on a local address, and closes both afterwards. */
async function studio(work) {
  const type = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
  const server = http
    .createServer((q, r) => {
      const f = join(root, decodeURIComponent(q.url.split('?')[0]));
      if (!existsSync(f) || !statSync(f).isFile()) return r.writeHead(404).end();
      r.writeHead(200, { 'content-type': type[extname(f)] ?? 'text/plain' });
      createReadStream(f).pipe(r);
    })
    .listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  const browser = await chromium.launch({ channel: 'msedge', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  await work(browser, `http://127.0.0.1:${server.address().port}/promo/film`);
  await browser.close();
  server.close();
}

const draw = (frames, name) =>
  studio(async (browser, at) => {
    // Each page takes a stretch of the film, so it seldom has to print a new note.
    const pages = Math.min(3, frames.length);
    await Promise.all(
      Array.from({ length: pages }, async (_, k) => {
        const mine = frames.slice(Math.floor((k * frames.length) / pages), Math.floor(((k + 1) * frames.length) / pages));
        const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
        page.on('pageerror', (e) => console.log(String(e)));
        await page.goto(`${at}/film.html`);
        await page.waitForFunction(() => window.ready, undefined, { timeout: 60000 });
        for (const f of mine) {
          await page.evaluate((n) => window.seek(n), f);
          writeFileSync(name(f), await page.screenshot({ type: 'jpeg', quality: 97 }));
        }
      }),
    );
  });

async function card() {
  await studio(async (browser, at) => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 2 });
    await page.goto(`${at}/card.html`);
    await page.waitForFunction(() => window.ready, undefined, { timeout: 60000 });
    writeFileSync(join(root, 'site/card.jpg'), await page.screenshot({ type: 'jpeg', quality: 86 }));
  });
  ffmpeg('-ss', '17', '-i', silent, '-frames:v', '1', '-q:v', '3', join(here, 'poster.jpg'));
  const [a, b, c, d] = [
    [2.6, 7.2, 1.4],
    [12.6, 17, 1.5],
    [29, 32.4, 1.2],
    [71.6, 76, 1.5],
  ].map(([from, to, speed]) => `trim=${film(from)}:${film(to)},setpts=(PTS-STARTPTS)/${speed}`);
  ffmpeg(
    '-i',
    silent,
    '-filter_complex',
    `[0:v]split=4[a][b][c][d];[a]${a}[e];[b]${b}[f];[c]${c}[g];[d]${d}[h];[e][f][g][h]concat=n=4,fps=10,scale=400:-1:flags=lanczos,split[x][y];[x]palettegen=max_colors=128:stats_mode=diff[p];[y][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    join(here, 'preview.gif'),
  );
}

/** The still people see before they press play. */
async function thumbnail() {
  await studio(async (browser, at) => {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 2 });
    await page.goto(`${at}/thumbnail.html`);
    await page.waitForFunction(() => window.ready, undefined, { timeout: 60000 });
    writeFileSync(join(here, 'thumbnail.jpg'), await page.screenshot({ type: 'jpeg', quality: 88 }));
  });
}

/** One cut, twice: over the best picture into build/film, over the light one into this folder. */
function both(name, args) {
  for (const [picture, to] of [
    [silent, join(work, name)],
    [light, join(here, name)],
  ])
    ffmpeg('-i', picture, ...args, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-t', String(END), '-movflags', '+faststart', to);
}

/** The words in the picture, as a caption file for people who can't see them. */
function captions() {
  const clock = (s, dot) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace('.', dot);
  const list = [
    ...SAYS.map(([a, b, l, , small]) => [film(a), film(b), [small, l.join(' ')].filter(Boolean).join(': ')]),
    [film(76.6), END - 0.2, 'vaultlint. hold yours up to it.'],
  ];
  const text = (dot) => list.map(([a, b, l], i) => `${i + 1}\n${clock(a, dot)} --> ${clock(b, dot)}\n${l}\n`).join('\n');
  writeFileSync(join(here, 'vaultlint.vtt'), `WEBVTT\n\n${text('.')}`);
  writeFileSync(join(here, 'vaultlint.srt'), text(','));
}

function cut() {
  ffmpeg(
    '-framerate',
    String(FPS),
    '-i',
    join(work, 'frames/%04d.jpg'),
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-crf',
    '16',
    '-pix_fmt',
    'yuv420p',
    '-vf',
    'scale=in_range=pc:out_range=tv:out_color_matrix=bt709:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp',
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-color_range',
    'tv',
    '-movflags',
    '+faststart',
    silent,
  );
  execFileSync(process.execPath, [join(here, 'sound.mjs'), sound], { stdio: 'inherit' });
  ffmpeg('-i', silent, '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', light);
  both('vaultlint-no-voice.mp4', ['-i', sound, '-map', '0:v', '-map', '1:a']);
  captions();
}

/** Puts a reading on the film, sentence by sentence. The sound steps back while somebody speaks. */
async function speak() {
  const { CUES, FILE } = await import('./cues.mjs');
  const files = [...new Set(CUES.map((c) => c.file ?? FILE))];
  // Read on different days, so not equally loud.
  const gains = files.map((f) => {
    const loud = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', join(here, 'voice', f), '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], {
      encoding: 'utf8',
    }).stderr;
    return -15.5 - Number(loud.match(/"input_i" : "([-\d.]+)"/)[1]);
  });
  CUES.forEach((c, i) => {
    const next = CUES[i + 1];
    if (next && c.at + c.to - c.from > next.at) throw new Error(`"${c.says}" runs into the next sentence`);
  });
  const all = (tag, of = CUES.map((_, i) => i)) => of.map((i) => `[${tag}${i}]`).join('');
  const takes = files.map((f, k) => {
    const mine = CUES.flatMap((c, i) => ((c.file ?? FILE) === f ? [i] : []));
    return `[${k + 2}:a]aresample=48000,highpass=f=70,volume=${gains[k].toFixed(2)}dB,aformat=channel_layouts=stereo,asplit=${mine.length}${all('v', mine)}`;
  });
  const parts = CUES.map((c, i) => {
    const from = Math.max(0, c.from - 0.05);
    const long = c.to + 0.1 - from;
    return `[v${i}]atrim=${from}:${from + long},asetpts=PTS-STARTPTS,afade=t=in:d=0.025,afade=t=out:st=${(long - 0.07).toFixed(3)}:d=0.07,adelay=${Math.round(c.at * 1000)}:all=1[p${i}]`;
  });
  const mix =
    `${takes.join(';')};${parts.join(';')};${all('p')}amix=inputs=${CUES.length}:normalize=0:duration=longest,apad=whole_dur=${END},alimiter=limit=0.8:level=0,asplit[voice][key];` +
    `[1:a][key]sidechaincompress=threshold=0.02:ratio=3:attack=80:release=600[under];[voice][under]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.84:level=0[a]`;
  const read = files.flatMap((f) => ['-i', join(here, 'voice', f)]);
  both('vaultlint.mp4', ['-i', sound, ...read, '-filter_complex', mix, '-map', '0:v', '-map', '[a]', '-metadata', 'title=vaultlint (voice: elevenlabs.io)']);
}

if (what === 'look') {
  const [dir, ...at] = rest;
  mkdirSync(dir, { recursive: true });
  await draw(
    at.map((s) => Math.round(Number(s) * FPS)),
    (f) => join(dir, `${String(f).padStart(4, '0')}.jpg`),
  );
} else if (what === 'card') await card();
else if (what === 'thumbnail') await thumbnail();
else if (what === 'voice') await speak();
else {
  if (what !== 'cut') {
    const [a = 0, b = END] = what === 'again' ? rest.map(Number) : [];
    await draw(
      Array.from({ length: total }, (_, f) => f).filter((f) => f >= a * FPS && f < b * FPS),
      (f) => join(work, 'frames', `${String(f).padStart(4, '0')}.jpg`),
    );
  }
  if (what !== 'again' || rest[2] !== 'only') cut();
}
