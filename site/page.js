import { CHAIN_NAMES } from './chains.js';
import { HERO, MARKED, SHEET, STANDING, TRY, UNREADABLE } from './cases.js';
import { sheet } from './lamp.js';
import { printNote, printSeal, printSheet } from './note.js';
import { GRAVE, GROUPS, WORDS } from './words.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== undefined));
  return e;
};
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = matchMedia('(max-width: 900px)');
const fonts = Promise.all(
  ['500 40px Caslon', '600 40px Caslon', 'italic 500 40px Caslon', '400 20px Sometype', '560 20px Sometype', '600 20px Sometype'].map((f) =>
    document.fonts.load(f),
  ),
);

/** A note on the table, and a lamp that wanders over it until someone takes it. */
function stage(box, canvas, { radius, tour, follow = 0 }) {
  const paper = sheet(canvas);
  if (!paper) return undefined;
  const s = paper.state;
  let printed;
  let held = false;
  let seen = false;
  let last = 0;
  let want = [...tour[0]];
  let hop = 0;
  let since = 0;
  s.lamp = [1.25, 0.2, radius];
  const lens = { x: 1.25, y: 0.2, lit: 0 };
  const tilt = { x: 0, y: 0 };
  const resize = () => {
    const r = canvas.getBoundingClientRect();
    // Phones stop at 4096 pixels a side.
    if (r.width) paper.resize(canvas.clientWidth, canvas.clientHeight, Math.min(devicePixelRatio || 1, 2, 4000 / canvas.clientHeight));
  };
  // A sheet can be taller than the window: the lamp stays on the part that shows.
  const shows = ([, y]) => {
    const r = canvas.getBoundingClientRect();
    const at = r.top + y * r.height;
    return at > 90 && at < innerHeight - 90;
  };
  const frame = (now) => {
    if (!seen || !printed) return;
    const dt = Math.min(50, now - last) / 1000;
    last = now;
    if (!held) {
      since += dt;
      if (since > tour[hop][2] || !shows(tour[hop])) {
        for (let i = 1; i <= tour.length; i++)
          if (i === tour.length || shows(tour[(hop + i) % tour.length])) {
            if (i < tour.length) since = 0;
            hop = (hop + i) % tour.length;
            break;
          }
      }
      want = [tour[hop][0] + 0.012 * Math.sin(now / 900), tour[hop][1] + 0.016 * Math.cos(now / 1130)];
    }
    const k = 1 - Math.exp(-dt * (held ? 16 : 2.1));
    lens.x += (want[0] - lens.x) * k;
    lens.y += (want[1] - lens.y) * k;
    lens.lit += (1 - lens.lit) * (1 - Math.exp(-dt * 5));
    tilt.x += ((lens.y - 0.5) * 0.11 * Math.min(1, s.aspect) - tilt.x) * (1 - Math.exp(-dt * 3));
    tilt.y += ((lens.x - 0.5) * 0.16 - tilt.y) * (1 - Math.exp(-dt * 3));
    s.lamp = [lens.x, lens.y, radius];
    s.lit = lens.lit;
    s.rx = tilt.x;
    s.ry = tilt.y;
    if (follow) s.x += ((0.5 - Math.max(0.2, Math.min(0.8, lens.x))) * s.aspect - s.x) * k;
    s.t = now / 1000;
    paper.draw();
    if (!still || held) requestAnimationFrame(frame);
  };
  const wake = () => {
    last = performance.now();
    requestAnimationFrame(frame);
  };
  const aim = (e) => {
    const r = canvas.getBoundingClientRect();
    want = paper.under((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    if (!held) {
      held = true;
      box.classList.add('used');
      if (still) wake();
    }
  };
  box.addEventListener('pointermove', aim);
  box.addEventListener('pointerdown', aim);
  box.addEventListener('pointerleave', () => {
    held = false;
    since = 0;
  });
  new IntersectionObserver(
    ([e]) => {
      if (e.isIntersecting === seen) return;
      seen = e.isIntersecting;
      if (seen) {
        if (still) Object.assign(lens, { x: tour[0][0], y: tour[0][1], lit: 1 });
        wake();
      }
    },
    { rootMargin: '80px' },
  ).observe(canvas);
  new ResizeObserver(() => {
    resize();
    if (printed) still ? wake() : paper.draw();
  }).observe(canvas);
  return {
    state: s,
    print(p) {
      printed = p;
      resize();
      paper.print(p);
      wake();
    },
    enter() {
      Object.assign(lens, { x: 1.2, y: 0.1, lit: 0 });
      hop = 0;
      since = 0;
    },
  };
}

// ---------- the note at the top ----------
printSeal($('seal'), HERO.address);
await fonts;
const top = stage($('hero-stage'), $('hero'), {
  radius: 0.36,
  follow: phone.matches ? 1 : 0,
  tour: [
    [0.485, 0.62, 9],
    [0.2, 0.5, 3],
    [0.55, 0.36, 3.4],
    [0.83, 0.72, 3],
  ],
});
if (top) {
  Object.assign(top.state, { curl: 0.13, curlAt: 0.35, zoom: phone.matches ? 2.05 : 1.02 });
  top.print(printNote(HERO));
} else $('hint').textContent = 'this browser can’t draw the lamp, so the table further down says it in words.';

// ---------- the sheet of robbed vaults ----------
const ledger = $('ledger');
for (const c of SHEET) {
  const how = el('td', { className: 'how' }, `${c.story} `, el('br'));
  for (const [t, href] of c.links) how.append(el('a', { href, textContent: t }));
  if (c.chain) how.append(el('a', { href: `?address=${c.address}&chain=${c.chain}#check`, textContent: 'check it here' }));
  ledger.append(
    el(
      'tr',
      {},
      el('td', {}, el('b', { textContent: c.title }), el('span', { className: 'when', textContent: c.over.toLowerCase() })),
      el('td', { className: 'gone', textContent: c.unit === 'dollars' ? `$${c.amount}` : `${c.amount} ${c.unit}` }),
      how,
      el(
        'td',
        { className: 'v' },
        el('span', {
          className: `verdict ${c.verdict}`,
          textContent: c.verdict === 'missed' ? 'stays dark' : c.rule,
        }),
        c.learned ? el('small', { textContent: 'learned from this one' }) : undefined,
      ),
    ),
  );
}
$('unreadable').textContent =
  `seven more couldn’t be read at all: ${UNREADABLE.map(([n, d, l, why]) => `${n} (${d.toLowerCase()}, ${l}; ${why})`).join(', ')}.`;
let pressed = false;
new IntersectionObserver(
  ([e], o) => {
    if (!e.isIntersecting || pressed) return;
    pressed = true;
    o.disconnect();
    const cols = phone.matches ? 2 : 4;
    const p = printSheet(SHEET, cols, phone.matches ? 0.42 : 0.62);
    $('sheet').style.aspectRatio = `${p.ink.width} / ${p.ink.height}`;
    const st = stage($('sheet-stage'), $('sheet'), { radius: phone.matches ? 0.058 : 0.185, tour: p.at.map((a) => [a.x, a.y, 3.2]) });
    if (!st) return;
    Object.assign(st.state, { curl: 0.05, curlAt: 1.2, zoom: 1.03 });
    st.print(p);
  },
  { rootMargin: '900px' },
).observe($('sheet'));

// ---------- the ones still standing, and the rules ----------
for (const n of STANDING) $('names').append(el('li', { textContent: n }));
for (const [n, why] of MARKED) $('marked').append(el('li', {}, el('b', { textContent: `${n}: ` }), why));
const grave = (id) => (GRAVE.critical.includes(id) ? 'critical' : GRAVE.high.includes(id) ? 'high' : 'medium');
for (const [title, std, ids] of GROUPS)
  $('groups').append(
    el(
      'div',
      { className: 'group' },
      el('h3', {}, title, el('span', { textContent: std })),
      el(
        'ul',
        { className: 'glow' },
        ...ids.map((id) => el('li', {}, el('b', { textContent: WORDS[id] }), el('small', { textContent: `${id}, ${grave(id)}` }))),
      ),
    ),
  );

// The dark room: words near the lamp glow. Without a pointer the lamp is the middle of the screen.
{
  const room = $('rules');
  const words = [...room.querySelectorAll('.glow b')];
  let at = [innerWidth * 0.36, innerHeight * 0.45];
  let due = false;
  const light = () => {
    due = false;
    const r = room.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) return;
    room.style.setProperty('--x', `${at[0] - r.left}px`);
    room.style.setProperty('--y', `${at[1] - r.top}px`);
    for (const w of words) {
      const b = w.getBoundingClientRect();
      const x = Math.max(b.left, Math.min(at[0], b.left + Math.min(b.width, w.textContent.length * 12)));
      const d = Math.hypot(at[0] - x, at[1] - (b.top + b.height / 2));
      w.style.setProperty('--g', Math.max(0, Math.min(1, 1.35 - d / 210)).toFixed(3));
    }
  };
  const ask = () => {
    if (!due) requestAnimationFrame(light);
    due = true;
  };
  addEventListener('scroll', ask, { passive: true });
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    at = [e.clientX, e.clientY];
    ask();
  });
  ask();
}

// ---------- check a vault ----------
let engine;
let turn = 0;
let shown;
const status = (t, bad) => {
  $('status').textContent = t;
  $('status').classList.toggle('bad', !!bad);
};
const wake = () => {
  if (engine) return engine;
  engine = new Worker('engine.js');
  engine.addEventListener('message', ({ data }) => data.id === turn && hear(data));
  engine.addEventListener('error', () => {
    status('the compiler could not start in this browser. the command line below works everywhere.', true);
    $('form').querySelector('button').disabled = false;
  });
  return engine;
};
const dedent = (lines) => {
  const n = Math.min(...lines.filter(([, t]) => t.trim()).map(([, t]) => /^\s*/.exec(t.replaceAll('\t', '    '))[0].length));
  return lines.map(([k, t]) => [k, t.replaceAll('\t', '    ').slice(n)]);
};
const short = (t, n = 66) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function hear(a) {
  if (a.step === 'source') return status('fetching its published source…');
  if (a.step === 'compiler')
    return status(
      `that is ${a.name}. waking solidity ${a.version.startsWith('0.8') || a.version.startsWith('0.9') ? '' : `${a.version} `}(a few megabytes, once)…`,
    );
  if (a.step === 'reading') return status(`reading ${a.files} ${a.files === 1 ? 'file' : 'files'}…`);
  $('form').querySelector('button').disabled = false;
  if (a.step === 'failed') return status(a.message, true);
  const f = a.findings;
  const best = f[0];
  const took = a.ms < 1000 ? `${a.ms} milliseconds` : `${(a.ms / 1000).toFixed(1)} seconds`;
  status(
    f.length
      ? `${f.length} ${f.length === 1 ? 'thing glows' : 'things glow'}. ${a.lines.toLocaleString('en')} lines, ${took}.`
      : `nothing glows. ${a.lines.toLocaleString('en')} lines against ${a.rules} rules in ${took}. that is a good sign, not a promise.`,
  );
  const lines = dedent(best ? best.around : a.quiet).slice(0, 9);
  $('result-stage').hidden = false;
  shown ??= stage($('result-stage'), $('result'), {
    radius: 0.36,
    follow: phone.matches ? 1 : 0,
    tour: [
      [0.47, 0.5, 8],
      [0.52, 0.66, 5],
      [0.2, 0.5, 3],
    ],
  });
  if (shown) {
    Object.assign(shown.state, { curl: 0.12, curlAt: 0.6, zoom: phone.matches ? 2.05 : 1.02 });
    const words = best ? WORDS[best.rule] : 'nothing glows here.';
    shown.enter();
    shown.print(
      printNote({
        address: a.address,
        title: a.name,
        over: CHAIN_NAMES[chosen.chain] ?? `chain ${chosen.chain}`,
        under: `solc ${a.compiler}, ${a.lines.toLocaleString('en')} lines`,
        amount: String(f.length),
        unit: f.length === 1 ? 'finding' : 'findings',
        code: lines.map(([n, t]) => ({ n: String(n), text: short(t), flaw: best && n === best.line })),
        rule: best?.rule,
        says: words ? [words] : [],
        micro: a.address,
        inks: best && ['critical', 'high'].includes(best.severity) ? ['#0f4a3c', '#a5401d'] : ['#0f4a3c', '#1d5a86'],
      }),
    );
  }
  $('found').replaceChildren(
    ...f.map((x) =>
      el(
        'li',
        { className: x.severity },
        el('div', { className: 'rule' }, x.rule, el('i', { textContent: x.severity })),
        el(
          'div',
          {},
          el('div', { className: 'say', textContent: WORDS[x.rule] ?? x.title }),
          el('p', { className: 'why', textContent: x.message }),
          el('p', { className: 'small', textContent: `${x.file.split('/').pop()}, line ${x.line}` }),
        ),
        el(
          'pre',
          {},
          el(
            'code',
            {},
            ...dedent(x.around)
              .slice(1, 8)
              .flatMap(([n, t]) => [
                el('span', { className: 'n', textContent: `${String(n).padStart(5)}  ` }),
                el('span', { className: n === x.line ? 'lit' : '', textContent: t }),
                '\n',
              ]),
          ),
        ),
      ),
    ),
  );
}

const chosen = { address: '', chain: 1 };
function check(address, chain) {
  Object.assign(chosen, { address: address.trim(), chain: Number(chain) });
  $('address').value = chosen.address;
  $('chain').value = String(chosen.chain);
  $('found').replaceChildren();
  if (!/^0x[0-9a-fA-F]{40}$/.test(chosen.address)) return status('an address is 0x and forty more characters.', true);
  $('form').querySelector('button').disabled = true;
  status('one moment…');
  wake().postMessage({ id: ++turn, ...chosen });
}
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  check($('address').value, $('chain').value);
});
for (const [i, [t, address, chain]] of TRY.entries()) {
  if (i) $('tries').append(', ');
  $('tries').append(el('button', { type: 'button', textContent: t, onclick: () => check(address, chain) }));
}
const asked = new URLSearchParams(location.search);
if (asked.get('address')) {
  const by = Object.entries(CHAIN_NAMES).find(([k, n]) => n === asked.get('chain') || k === asked.get('chain'));
  check(asked.get('address'), by?.[0] ?? 1);
}
