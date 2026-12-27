// The sound, made from nothing but arithmetic: a wall switch, a tube that strikes and hums, a glass note for every
// line that glows, paper, a press, and a low chord under it. Every moment comes from beats.mjs.
//   node sound.mjs out.wav
import { writeFileSync } from 'node:fs';
import { CLICK, END, film, GLOWS, KEYS, LAMP, LAND, PRESS, S, SWITCH } from './beats.mjs';

const RATE = 48000;
const N = Math.round(END * RATE);
const TAU = 2 * Math.PI;
const dry = [new Float32Array(N), new Float32Array(N)];
const wet = [new Float32Array(N), new Float32Array(N)];
let seed = 11;
const noise = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 1073741824 - 1;
};
const midi = (n) => 440 * 2 ** ((n - 69) / 12);
/** Adds a sound at a moment of the story. `pan` runs from -1 to 1, `room` says how much of it echoes. */
function put(at, seconds, volume, make, { pan = 0, room = 0.2 } = {}) {
  const from = Math.round(film(Math.max(0, at)) * RATE);
  const n = Math.round(seconds * RATE);
  const l = Math.cos(((pan + 1) * Math.PI) / 4);
  const r = Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < n; i++) {
    const k = from + i;
    if (k < 0 || k >= N) continue;
    const v = make(i / RATE) * volume;
    dry[0][k] += v * l;
    dry[1][k] += v * r;
    wet[0][k] += v * l * room;
    wet[1][k] += v * r * room;
  }
}
/** Noise through a band around `hz`. */
const band = (hz, q) => {
  let a = 0;
  let b = 0;
  const f = 2 * Math.sin((Math.PI * hz) / RATE);
  return () => {
    const h = noise() - a - q * b;
    b += f * h;
    a += f * b;
    return b;
  };
};
const tick = (at, volume, hz, { pan = 0, long = 90, room = 0.12 } = {}) => {
  const n = band(hz, 0.5);
  put(at, 0.12, volume, (t) => n() * Math.exp(-t * long) + 0.25 * Math.sin(TAU * hz * 0.31 * t) * Math.exp(-t * long * 1.4), { pan, room });
};
const thud = (at, volume, hz = 70) =>
  put(at, 0.6, volume, (t) => Math.sin(TAU * (hz + 42 * Math.exp(-t * 42)) * t) * Math.exp(-t * 11) * Math.min(1, t / 0.002), { room: 0.3 });
/** Glass: a struck partial series that isn't quite in tune with itself. */
const glass = (at, n, volume, { pan = 0, long = 2.2 } = {}) => {
  const hz = midi(n);
  put(
    at,
    long * 2,
    0.13 * volume,
    (t) =>
      Math.min(1, t / 0.003) *
      (Math.sin(TAU * hz * t + 1.4 * Math.sin(TAU * hz * 2.76 * t) * Math.exp(-t * 9)) * Math.exp((-t * 3) / long) +
        0.34 * Math.sin(TAU * hz * 2.004 * t) * Math.exp((-t * 5) / long) +
        0.12 * Math.sin(TAU * hz * 5.41 * t) * Math.exp((-t * 16) / long)),
    { pan, room: 0.75 },
  );
};

// The switch on the wall: down, and at the end up again.
for (const [i, at] of SWITCH.entries()) {
  tick(at - 0.05, 0.35, 2600);
  tick(at, 0.8, i ? 1700 : 1350);
  thud(at, 0.34, i ? 105 : 62);
}
// The tube: two false starts, then a hum that stays as long as the lamp is on.
for (const [on, off] of LAMP) {
  for (const [d, v] of [
    [0, 0.24],
    [0.12, 0.34],
    [0.25, 0.42],
  ]) {
    tick(on + d, v, 5200, { long: 160 });
    glass(on + d, 98 + d * 20, 0.1, { long: 0.3 });
  }
  const long = film(off) - film(on) - 0.25;
  const air = band(3400, 0.9);
  put(
    on + 0.25,
    long,
    0.0105,
    (t) =>
      Math.min(1, t / 0.35, (long - t) / 0.05) *
      (Math.sin(TAU * 100 * t) +
        0.7 * Math.sin(TAU * 200.3 * t) +
        0.42 * Math.sin(TAU * 300 * t + Math.sin(t)) +
        0.2 * Math.sin(TAU * 600.7 * t) * (0.7 + 0.3 * Math.sin(TAU * 0.7 * t)) +
        0.35 * air()),
    { room: 0.05 },
  );
  tick(off - 0.02, 0.3, 3000, { long: 130 });
}
// A line starts to glow.
const scale = [74, 77, 81, 74, 76, 79, 81, 86, 77, 81, 79, 86];
GLOWS.forEach((at, i) => {
  glass(at, scale[i % scale.length], 0.95, { pan: (i % 2 ? 1 : -1) * 0.25 });
  glass(at + 0.09, scale[i % scale.length] + 7, 0.45, { pan: (i % 2 ? -1 : 1) * 0.3 });
  if ([2, 7, 11].includes(i)) glass(at + 0.18, scale[i % scale.length] + 12, 0.4, { long: 3.4 });
});
// Paper landing: a breath of air, then the sheet.
for (const at of LAND) {
  const air = band(900, 1.2);
  put(at - 0.55, 0.75, 0.11, (t) => air() * Math.sin((Math.PI * t) / 0.75) ** 2, { room: 0.2 });
  tick(at, 0.32, 1100, { long: 55 });
  tick(at + 0.03, 0.2, 2400, { long: 70 });
  thud(at, 0.16, 92);
}
// The camera moving over the sheet: a hush of air each time.
for (const at of [23.3, 26.3, 29.2, 32.1]) {
  const air = band(620, 1.3);
  put(at - 0.1, 1.1, 0.075, (t) => air() * Math.sin((Math.PI * t) / 1.1) ** 2, { pan: 0.2, room: 0.4 });
}
// Keys, one for every other character, and the button.
for (let i = 0; i < 21; i++)
  tick(KEYS[0] + (i / 21) * (KEYS[1] - KEYS[0]) + 0.012 * noise(), 0.15 + 0.05 * Math.abs(noise()), 2300 + 500 * noise(), { long: 150, pan: -0.2 + i * 0.02 });
tick(CLICK, 0.42, 1500);
thud(CLICK, 0.14, 120);
// The press: a drum that turns, one beat for every pull.
for (let t = PRESS[0]; t < PRESS[1]; t += 0.125) {
  tick(t, 0.2, 700, { long: 45, pan: ((t - PRESS[0]) / (PRESS[1] - PRESS[0])) * 1.2 - 0.6 });
  thud(t, 0.09, 84);
}
{
  const roll = band(420, 0.8);
  const long = PRESS[1] - PRESS[0];
  put(PRESS[0], long, 0.12, (t) => roll() * Math.min(1, t / 0.1, (long - t) / 0.15) * (0.75 + 0.25 * Math.sin(TAU * 8 * t)), { room: 0.15 });
}
// Names passing under the lamp.
for (let i = 0; i < 20; i++) glass(51.4 + i * 0.29, [62, 65, 69, 74][i % 4], 0.14, { pan: i < 11 ? -0.3 : 0.3, long: 0.9 });

// The chord. Warm in daylight, open and low in the dark.
const chords = [
  [0, [43, 50, 59, 62, 66]],
  [SWITCH[0], [38, 45, 53]],
  [9.9, [34, 46, 53, 57]],
  [15.0, [33, 45, 52, 57]],
  [S.sheet, [38, 50, 57, 60]],
  [26.4, [34, 46, 53, 62]],
  [32.4, [41, 48, 57, 64]],
  [S.check, [43, 50, 59, 62, 66]],
  [S.standing, [38, 50, 57, 64]],
  [54.4, [41, 48, 57, 60]],
  [S.honest, [33, 45, 52]],
  [67.0, [34, 41, 53]],
  [S.mark, [38, 45, 57, 62]],
  [SWITCH[1], [43, 50, 59, 62, 66, 69]],
  [Number.POSITIVE_INFINITY, []],
];
chords.slice(0, -1).forEach(([from, notes], c) => {
  const next = chords[c + 1][0];
  const long = (next < 1e3 ? film(next) : END + 1) - film(from) + 1.8;
  notes.forEach((n, i) => {
    const hz = midi(n);
    const drift = 0.09 + i * 0.041;
    put(
      from - 0.3,
      long,
      0.019 * (n < 44 ? 1.7 : 1),
      (t) =>
        Math.min(1, t / 1.1, (long - t) / 1.6) *
        (0.74 + 0.26 * Math.sin(TAU * drift * t + i * 1.7)) *
        (Math.sin(TAU * hz * t) + 0.55 * Math.sin(TAU * hz * 1.0035 * t) + 0.2 * Math.sin(TAU * 2 * hz * t) + 0.06 * Math.sin(TAU * 3.002 * hz * t)),
      { pan: (i - 1.5) * 0.28, room: 0.35 },
    );
  });
});
for (const [i, n] of [55, 62, 66, 71, 74, 78].entries()) glass(SWITCH[1] + 0.35 + i * 0.075, n, 0.6 - i * 0.05, { pan: (i - 2.5) * 0.14, long: 4.6 });

// The room: echoes that feed themselves, then two that blur them.
const echo = (x, times, blur) => {
  const y = new Float32Array(N);
  for (const [ms, g] of times) {
    const d = Math.round((ms * RATE) / 1000);
    const b = new Float32Array(d);
    let p = 0;
    let low = 0;
    for (let i = 0; i < N; i++) {
      const o = b[p];
      low += (o - low) * 0.42;
      b[p] = x[i] + low * g;
      y[i] += o * 0.25;
      p = (p + 1) % d;
    }
  }
  for (const ms of blur) {
    const d = Math.round((ms * RATE) / 1000);
    const b = new Float32Array(d);
    let p = 0;
    for (let i = 0; i < N; i++) {
      const o = b[p];
      const v = y[i] + o * 0.6;
      b[p] = v;
      y[i] = o - 0.6 * v;
      p = (p + 1) % d;
    }
  }
  return y;
};
const room = [
  echo(
    wet[0],
    [
      [43.1, 0.84],
      [49.7, 0.83],
      [56.3, 0.81],
      [63.7, 0.79],
    ],
    [5.1, 1.7],
  ),
  echo(
    wet[1],
    [
      [44.9, 0.84],
      [51.1, 0.83],
      [57.7, 0.81],
      [62.3, 0.79],
    ],
    [5.3, 1.9],
  ),
];
const mix = [0, 1].map((c) => dry[c].map((v, i) => v + room[c][i] * 0.9));
// Loud moments bend instead of clipping.
let peak = 0;
for (const c of mix) for (let i = 0; i < N; i++) c[i] = Math.tanh(c[i] * 2.1);
for (const c of mix) for (const v of c) peak = Math.max(peak, Math.abs(v));
const gain = 0.72 / peak;
const fade = (i) => Math.min(1, i / (0.05 * RATE), (N - i) / (1.8 * RATE));
const wav = Buffer.alloc(44 + N * 4);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + N * 4, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++)
  for (const c of [0, 1]) wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, mix[c][i] * gain * fade(i))) * 32767), 44 + i * 4 + c * 2);
writeFileSync(process.argv[2] ?? 'sound.wav', wav);
console.log(`sound ${END} s, peak before ${peak.toFixed(2)}`);
