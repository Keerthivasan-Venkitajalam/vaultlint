// Prints a note for a contract. Every curve on it is computed from the contract's address, so no
// two are alike and the same address always prints the same note.
// Returns two layers: the ink you see by daylight, and what only shows under the lamp.

export const W = 2400;
export const H = 1140;

const TAU = Math.PI * 2;

/** A small generator seeded by the address (mulberry32 over an FNV hash). */
function seeded(text) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bytesOf = (address) => (address.replace(/^0x/, '').match(/../g) ?? []).map((b) => parseInt(b, 16) || 0);

function layer(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/** Split-fountain printing: one plate, two inks that run into each other across the sheet. */
function fountain(g, w, from, to, alpha = 1) {
  const f = g.createLinearGradient(0, 0, w, 0);
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const s = t * t * (3 - 2 * t);
    f.addColorStop(t, css(mix(from, to, s), alpha));
  }
  return f;
}

/** The family of curves a rose engine cuts: the same wave, turned a little each time. */
function rosette(g, cx, cy, r, { petals, inner, waves, turns, phase, squash = 1 }) {
  for (let i = 0; i < turns; i++) {
    const p = (i / turns) * TAU;
    g.beginPath();
    for (let a = 0; a <= 720; a++) {
      const th = (a / 720) * TAU;
      const k = inner + (1 - inner) * (0.5 + 0.5 * Math.sin(petals * th + p + phase)) * (0.82 + 0.18 * Math.cos(waves * th - p));
      const x = cx + Math.cos(th) * r * k;
      const y = cy + Math.sin(th) * r * k * squash;
      if (a) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }
}

/** A woven band along a line from (x0,y0) to (x1,y1). */
function ribbon(g, x0, y0, x1, y1, half, { waves, strands, beat, phase }) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  const steps = Math.round(len / 3);
  for (let i = 0; i < strands; i++) {
    const p = (i / strands) * TAU + phase;
    g.beginPath();
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const env = 0.62 + 0.38 * Math.cos(t * TAU * beat);
      const d = Math.sin(t * TAU * waves + p) * half * env;
      const x = x0 + ux * len * t - uy * d;
      const y = y0 + uy * len * t + ux * d;
      if (s) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }
}

/** Light on a vault door, by position: 0 is black, 1 is paper. The engraver's lines take their weight from it. */
function door(x, y, turn) {
  const r = Math.hypot(x, y);
  const a = Math.atan2(y, x);
  if (r > 1) return 1;
  const height = (px, py) => {
    const q = Math.hypot(px, py);
    const b = Math.atan2(py, px);
    let h = 0;
    const step = (at, w, v) => {
      h += v / (1 + Math.exp((q - at) / w));
    };
    step(0.985, 0.006, 0.13);
    step(0.84, 0.008, -0.075);
    step(0.79, 0.012, 0.11);
    step(0.6, 0.007, -0.05);
    step(0.565, 0.01, 0.06);
    // bolts in the ring
    const n = 20;
    const bolt = ((((b / TAU) * n) % 1) + 1.5) % 1;
    const bd = Math.hypot((bolt - 0.5) * (TAU / n) * 0.912, q - 0.912);
    h += 0.055 / (1 + Math.exp((bd - 0.036) / 0.005));
    // the wheel: rim, five spokes, hub
    h += 0.13 * Math.exp(-(((q - 0.4) / 0.028) ** 4));
    const s = ((((((b - turn) / TAU) * 5) % 1) + 1.5) % 1) - 0.5;
    const across = Math.abs(s * (TAU / 5) * q);
    if (q < 0.52) h += 0.11 * Math.exp(-((across / 0.023) ** 4)) * (q > 0.08 ? 1 : 0);
    const knob = Math.hypot(across, q - 0.515);
    h += 0.12 * Math.max(0, 1 - (knob / 0.05) ** 2);
    h += 0.2 * Math.sqrt(Math.max(0, 1 - (q / 0.13) ** 2));
    return h;
  };
  const e = 0.007;
  const dx = (height(x + e, y) - height(x - e, y)) / (2 * e);
  const dy = (height(x, y + e) - height(x, y - e)) / (2 * e);
  // Lit from the upper left, with the brushed steel catching light in two fans.
  const l = (0.5 * dx * 1.5 + 0.62 * dy * 1.5 + 0.82) / Math.sqrt(1 + 2.25 * (dx * dx + dy * dy));
  const fan = Math.cos(2 * (a + 0.8));
  const metal = r > 0.985 ? -0.45 : r > 0.84 ? 0.1 * fan : r > 0.6 ? -0.2 + 0.24 * fan : r > 0.43 ? -0.34 + 0.2 * fan : -0.1 + 0.16 * fan;
  const fall = -0.16 * (x + y);
  // The wheel throws a soft shadow on the plate behind it.
  const over = height(x - 0.035, y - 0.045) - height(x, y);
  const cast = r < 0.58 ? -2.6 * Math.max(0, over) : 0;
  return Math.max(0.02, Math.min(1, l + metal * 0.75 + fall + cast));
}

function engraveDoor(g, cx, cy, R, turn) {
  const width = (x, y) => (1 - door((x - cx) / R, (y - cy) / R, turn)) ** 1.05;
  // Rings first, each as one filled ribbon whose weight follows the light.
  const gap = 5.1;
  for (let r = 5; r < R; r += gap) {
    const n = Math.max(60, Math.round(r * 2.2));
    const out = [];
    const back = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const w = 0.3 + width(cx + c * r, cy + s * r) * (gap * 0.86);
      out.push([cx + c * (r + w / 2), cy + s * (r + w / 2)]);
      back.push([cx + c * (r - w / 2), cy + s * (r - w / 2)]);
    }
    g.beginPath();
    for (const [i, [x, y]] of out.entries()) i ? g.lineTo(x, y) : g.moveTo(x, y);
    for (const [x, y] of back.reverse()) g.lineTo(x, y);
    g.fill();
  }
  // Cross-hatching only where it is dark.
  g.lineCap = 'round';
  for (let d = -R * 1.42; d < R * 1.42; d += 6.6) {
    let open = false;
    g.beginPath();
    for (let t = -R; t <= R; t += 3) {
      const x = cx + (d + t) * Math.SQRT1_2;
      const y = cy + (t - d) * Math.SQRT1_2;
      const dark = Math.hypot(x - cx, y - cy) < R * 0.985 && width(x, y) > 0.6;
      if (dark && open) g.lineTo(x, y);
      else if (dark) g.moveTo(x, y);
      open = dark;
    }
    g.lineWidth = 1.15;
    g.stroke();
  }
}

/** Numerals cut as an engraver would: an outline, and a shadow built from lines. */
function numerals(g, text, x, y, size, ink, align = 'right') {
  g.save();
  g.font = `600 ${size}px Caslon`;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  const w = g.measureText(text).width;
  const x0 = align === 'right' ? x - w : x;
  const hatch = layer(Math.ceil(w + 60), Math.ceil(size * 1.3));
  const q = hatch.getContext('2d');
  q.font = g.font;
  q.textBaseline = 'alphabetic';
  // shadow
  for (let i = 12; i > 0; i--) q.fillText(text, 14 + i, size + i);
  q.globalCompositeOperation = 'source-in';
  q.fillStyle = '#000';
  const lines = layer(hatch.width, hatch.height);
  const p = lines.getContext('2d');
  p.strokeStyle = '#000';
  p.lineWidth = 1.7;
  for (let k = -hatch.height; k < hatch.width; k += 5) {
    p.beginPath();
    p.moveTo(k, 0);
    p.lineTo(k + hatch.height, hatch.height);
    p.stroke();
  }
  q.drawImage(lines, 0, 0);
  q.globalCompositeOperation = 'destination-out';
  q.lineWidth = 7;
  q.strokeText(text, 14, size);
  q.fillText(text, 14, size);
  q.globalCompositeOperation = 'source-in';
  q.fillStyle = ink;
  q.fillRect(0, 0, hatch.width, hatch.height);
  g.drawImage(hatch, x0 - 14, y - size);
  g.fillStyle = ink;
  g.fillText(text, x, y);
  // a white line down the inside of the strokes
  g.globalCompositeOperation = 'destination-out';
  g.lineWidth = 1.6;
  g.setLineDash([2.5, 4]);
  g.strokeStyle = 'rgba(0,0,0,.9)';
  g.save();
  g.translate(0, 0);
  g.strokeText(text, x, y);
  g.restore();
  g.restore();
}

function micro(g, text, x, y, w, size) {
  g.font = `500 ${size}px Sometype`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  const unit = `${text} · `;
  const uw = g.measureText(unit).width;
  g.save();
  g.beginPath();
  g.rect(x, y - size, w, size * 2);
  g.clip();
  for (let k = x; k < x + w; k += uw) g.fillText(unit, k, y);
  g.restore();
}

const FIBRES = ['#5cc8ff', '#ffd84d', '#ff5a4d', '#5cc8ff'];
export const GLOW = '#e4ff5c';

/**
 * spec: { address, title, over, under, amount, unit, code: [{ n, text, flaw }], says, rule, inks: [from, to], micro }
 */
export function printNote(spec) {
  const b = bytesOf(spec.address);
  while (b.length < 20) b.push(((b[b.length - 1] ?? 7) * 31) & 255);
  const rnd = seeded(spec.address.toLowerCase());
  const [from, to] = (spec.inks ?? ['#0f4a3c', '#a5401d']).map(hex);
  const ink = layer(W, H);
  const uv = layer(W, H);
  const g = ink.getContext('2d');
  const u = uv.getContext('2d');
  const f = (a) => fountain(g, W, from, to, a);
  const M = 44;

  // The ground: two sets of fine waves that beat against each other.
  g.save();
  g.beginPath();
  g.rect(M, M, W - 2 * M, H - 2 * M);
  g.clip();
  g.lineWidth = 1;
  g.strokeStyle = f(0.3);
  const k1 = 2 + (b[0] % 4);
  const k2 = 5 + (b[1] % 5);
  for (let y = -80; y < H + 80; y += 7.5) {
    g.beginPath();
    for (let x = M; x <= W - M; x += 8) {
      const t = x / W;
      const v = y + 26 * Math.sin(t * TAU * k1 + b[2] / 40 + y / 190) + 9 * Math.sin(t * TAU * k2 - y / 64);
      if (x > M) g.lineTo(x, v);
      else g.moveTo(x, v);
    }
    g.stroke();
  }
  g.restore();

  // Rosettes: a big one under the code, one under the numerals.
  g.lineWidth = 0.95;
  g.strokeStyle = f(0.42);
  rosette(g, 1470, 520, 640, { petals: 9 + (b[3] % 8), inner: 0.16, waves: 3 + (b[4] % 5), turns: 26, phase: b[5] / 40, squash: 0.62 });
  g.strokeStyle = f(0.5);
  rosette(g, W - 420, H - 275, 250, { petals: 14 + (b[6] % 9), inner: 0.38, waves: 4 + (b[7] % 6), turns: 20, phase: b[8] / 40, squash: 0.62 });

  // Quiet paper behind the code, so it can be read.
  const quiet = g.createRadialGradient(1450, 505, 60, 1450, 505, 720);
  quiet.addColorStop(0, 'rgba(0,0,0,.86)');
  quiet.addColorStop(0.62, 'rgba(0,0,0,.7)');
  quiet.addColorStop(1, 'rgba(0,0,0,0)');
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = quiet;
  g.setTransform(1, 0, 0, 0.6, 0, 200);
  g.fillRect(500, -400, 1900, 1900);
  g.restore();

  // The frame: woven bands with a rosette in each corner.
  g.strokeStyle = f(0.92);
  g.lineWidth = 1.25;
  const band = { waves: 34 + (b[9] % 12), strands: 10, beat: 9 + (b[10] % 5), phase: b[11] / 40 };
  const side = { ...band, waves: Math.round(band.waves * 0.46), beat: Math.round(band.beat * 0.46) };
  const e = M + 34;
  ribbon(g, e + 60, e, W - e - 60, e, 24, band);
  ribbon(g, e + 60, H - e, W - e - 60, H - e, 24, band);
  ribbon(g, e, e + 60, e, H - e - 60, 24, side);
  ribbon(g, W - e, e + 60, W - e, H - e - 60, 24, side);
  for (const [x, y] of [
    [e, e],
    [W - e, e],
    [e, H - e],
    [W - e, H - e],
  ]) {
    g.save();
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.arc(x, y, 62, 0, TAU);
    g.fill();
    g.restore();
    rosette(g, x, y, 62, { petals: 8 + (b[12] % 6), inner: 0.12, waves: 3, turns: 12, phase: b[13] / 40 });
  }
  g.lineWidth = 2.2;
  g.strokeRect(M, M, W - 2 * M, H - 2 * M);
  g.lineWidth = 1.1;
  g.strokeRect(e + 34, e + 34, W - 2 * e - 68, H - 2 * e - 68);
  g.fillStyle = f(0.85);
  const tiny = spec.micro ?? spec.address;
  micro(g, tiny, e + 44, e + 45, W - 2 * e - 88, 11);
  micro(g, tiny, e + 44, H - e - 45, W - 2 * e - 88, 11);

  // The door.
  const dx = 430;
  const dy = 560;
  const R = 300;
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.beginPath();
  g.arc(dx, dy, R + 26, 0, TAU);
  g.fill();
  g.restore();
  g.fillStyle = f(1);
  g.strokeStyle = f(1);
  engraveDoor(g, dx, dy, R, (b[14] / 255) * TAU);
  g.lineWidth = 1.2;
  g.strokeStyle = f(0.95);
  for (let i = 0; i < 6; i++) {
    g.beginPath();
    for (let a = 0; a <= 720; a++) {
      const th = (a / 720) * TAU;
      const r = R + 15 + 7 * Math.sin(th * (44 + (b[15] % 12)) + (i / 6) * TAU);
      const x = dx + Math.cos(th) * r;
      const y = dy + Math.sin(th) * r;
      if (a) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }

  // Letters.
  g.fillStyle = f(1);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  let size = 104;
  g.font = `500 ${size}px Caslon`;
  while (g.measureText(spec.title).width > 900 && size > 40) {
    size -= 4;
    g.font = `500 ${size}px Caslon`;
  }
  g.fillText(spec.title, 800, 236);
  const tw = g.measureText(spec.title).width;
  g.font = 'italic 500 40px Caslon';
  if (spec.over) g.fillText(spec.over, 800 + tw + 34, 236);

  // The code, as the text of the note.
  const cx = 800;
  const cy = 312;
  const lead = spec.lead ?? 44;
  const type = spec.type ?? 29;
  const rows = [];
  spec.code.forEach((l, i) => {
    const y = cy + i * lead;
    g.font = `400 ${Math.round(type * 0.72)}px Sometype`;
    g.fillStyle = f(0.6);
    g.textAlign = 'right';
    g.fillText(l.n ?? '', cx + 46, y);
    g.textAlign = 'left';
    g.font = `560 ${type}px Sometype`;
    g.fillStyle = f(1);
    g.fillText(l.text, cx + 74, y);
    rows.push({ ...l, x: cx + 74, y, w: g.measureText(l.text).width });
  });

  // The amount, and the numbers.
  if (spec.amount) {
    numerals(g, spec.amount, W - 184, H - 206, spec.amount.length > 9 ? 150 : 190, f(1));
    g.font = 'italic 500 38px Caslon';
    g.fillStyle = f(1);
    g.textAlign = 'right';
    g.fillText(spec.unit ?? '', W - 188, H - 150);
  }
  g.textAlign = 'left';
  g.font = 'italic 500 36px Caslon';
  g.fillStyle = f(1);
  if (spec.under) g.fillText(spec.under, 800, H - 196);
  const serial = '#b3341a';
  g.fillStyle = serial;
  g.font = '600 34px Sometype';
  g.letterSpacing = '3px';
  g.fillText(spec.address, 800, H - 148);
  g.textAlign = 'right';
  g.font = '600 30px Sometype';
  g.fillText(`Nº ${spec.address.slice(2, 10).toUpperCase()}`, W - 176, 196);
  g.letterSpacing = '0px';

  // ---- under the lamp ----
  // Fibres in the paper, scattered by the address.
  u.lineCap = 'round';
  for (let i = 0; i < 190; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const a = rnd() * TAU;
    const l = 14 + rnd() * 34;
    const bend = (rnd() - 0.5) * 34;
    u.strokeStyle = FIBRES[Math.floor(rnd() * FIBRES.length)];
    u.globalAlpha = 0.35 + rnd() * 0.5;
    u.lineWidth = 1.3 + rnd() * 1.4;
    u.beginPath();
    u.moveTo(x, y);
    u.quadraticCurveTo(
      x + Math.cos(a) * l * 0.5 - Math.sin(a) * bend,
      y + Math.sin(a) * l * 0.5 + Math.cos(a) * bend,
      x + Math.cos(a) * l,
      y + Math.sin(a) * l,
    );
    u.stroke();
  }
  u.globalAlpha = 1;
  // Serial numbers fluoresce orange, as they do on real paper.
  u.fillStyle = '#ff8a3c';
  u.textAlign = 'left';
  u.textBaseline = 'alphabetic';
  u.font = '600 34px Sometype';
  u.letterSpacing = '3px';
  u.globalAlpha = 0.8;
  u.fillText(spec.address, 800, H - 148);
  u.textAlign = 'right';
  u.font = '600 30px Sometype';
  u.fillText(`Nº ${spec.address.slice(2, 10).toUpperCase()}`, W - 176, 196);
  u.letterSpacing = '0px';
  u.globalAlpha = 1;
  // A hidden ring around the door.
  u.strokeStyle = '#4fb7ff';
  u.globalAlpha = 0.5;
  u.lineWidth = 1.6;
  rosette(u, dx, dy, R * 0.98, { petals: 12 + (b[16] % 7), inner: 0.42, waves: 5, turns: 9, phase: b[17] / 40 });
  u.globalAlpha = 1;
  // The rest of the code, faint: enough to read by.
  u.textAlign = 'left';
  u.font = `560 ${type}px Sometype`;
  for (const r of rows) {
    u.fillStyle = r.flaw ? GLOW : '#9a90e8';
    u.globalAlpha = r.flaw ? 1 : 0.72;
    u.fillText(r.text, r.x, r.y);
  }
  u.globalAlpha = 1;
  // The marks: a pencil line under each flaw, and what is wrong with it.
  u.strokeStyle = GLOW;
  u.fillStyle = GLOW;
  const marks = rows.filter((r) => r.flaw);
  for (const r of marks) {
    u.lineWidth = 4.5;
    u.beginPath();
    for (let x = -6; x <= r.w + 10; x += 6) {
      const y = r.y + 12 + 1.8 * Math.sin(x / 23 + r.y) + 1.1 * Math.sin(x / 7.3);
      if (x > -6) u.lineTo(r.x + x, y);
      else u.moveTo(r.x + x, y);
    }
    u.stroke();
  }
  if (spec.rule) {
    const y = spec.sayAt ?? cy + spec.code.length * lead + 40;
    u.font = '600 34px Sometype';
    u.fillText(spec.rule, cx + 74, y);
    u.font = 'italic 500 58px Caslon';
    (spec.says ?? []).forEach((l, i) => {
      u.fillText(l, cx + 74, y + 66 + i * 62);
    });
  } else if (spec.says) {
    u.fillStyle = '#8fdcff';
    u.font = 'italic 500 58px Caslon';
    spec.says.forEach((l, i) => {
      u.fillText(l, cx + 74, (spec.sayAt ?? cy + spec.code.length * lead + 60) + i * 62);
    });
  }
  return { ink, uv, rows };
}

/** A smaller note for the uncut sheet: 1200 × 800, few words, drawn big enough to read in a crowd. */
function stub(g, u, spec, X, Y) {
  const w = 1200;
  const h = 800;
  const b = bytesOf(spec.address);
  const rnd = seeded(spec.address.toLowerCase());
  const [from, to] = spec.inks.map(hex);
  g.save();
  g.translate(X, Y);
  u.save();
  u.translate(X, Y);
  const f = (a) => fountain(g, w, from, to, a);
  g.save();
  g.beginPath();
  g.rect(26, 26, w - 52, h - 52);
  g.clip();
  g.strokeStyle = f(0.3);
  g.lineWidth = 1.2;
  const k1 = 1 + (b[0] % 3);
  for (let y = -60; y < h + 60; y += 10) {
    g.beginPath();
    for (let x = 0; x <= w; x += 10) {
      const v = y + 24 * Math.sin((x / w) * TAU * k1 + b[2] / 40 + y / 170) + 7 * Math.sin((x / w) * TAU * (4 + (b[1] % 4)) - y / 50);
      if (x) g.lineTo(x, v);
      else g.moveTo(x, v);
    }
    g.stroke();
  }
  g.strokeStyle = f(0.5);
  g.lineWidth = 1.2;
  rosette(g, w * 0.7, h * 0.72, 330, { petals: 8 + (b[3] % 9), inner: 0.2, waves: 3 + (b[4] % 5), turns: 20, phase: b[5] / 40, squash: 0.78 });
  g.restore();
  g.strokeStyle = f(0.95);
  g.lineWidth = 1.6;
  const band = { waves: 20 + (b[9] % 9), strands: 8, beat: 6 + (b[10] % 4), phase: b[11] / 40 };
  ribbon(g, 86, 52, w - 86, 52, 17, band);
  ribbon(g, 86, h - 52, w - 86, h - 52, 17, band);
  const side = { ...band, waves: Math.round(band.waves * 0.62), beat: Math.round(band.beat * 0.62) };
  ribbon(g, 52, 86, 52, h - 86, 17, side);
  ribbon(g, w - 52, 86, w - 52, h - 86, 17, side);
  for (const [x, y] of [
    [52, 52],
    [w - 52, 52],
    [52, h - 52],
    [w - 52, h - 52],
  ])
    rosette(g, x, y, 40, { petals: 7 + (b[12] % 5), inner: 0.12, waves: 3, turns: 9, phase: b[13] / 40 });
  g.lineWidth = 2.4;
  g.strokeRect(26, 26, w - 52, h - 52);
  g.fillStyle = f(1);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  let size = 118;
  g.font = `500 ${size}px Caslon`;
  while (g.measureText(spec.title).width > 700 && size > 40) {
    size -= 4;
    g.font = `500 ${size}px Caslon`;
  }
  g.fillText(spec.title, 108, 196);
  g.font = 'italic 500 42px Caslon';
  g.fillText(spec.over, 110, 252);
  g.fillStyle = '#b3341a';
  g.textAlign = 'right';
  g.font = '600 31px Sometype';
  g.letterSpacing = '2px';
  g.fillText(`Nº ${spec.address.slice(2, 10).toUpperCase()}`, w - 104, 142);
  g.letterSpacing = '0px';
  numerals(g, spec.amount, w - 112, h - 142, 200, f(1));
  g.font = 'italic 500 42px Caslon';
  g.fillStyle = f(1);
  g.textAlign = 'right';
  g.fillText(spec.unit, w - 114, h - 92);
  const at = 336;
  const lead = 58;
  g.textAlign = 'left';
  spec.code.forEach((l, i) => {
    g.font = `560 38px Sometype`;
    g.fillStyle = f(1);
    g.fillText(l.text, 110, at + i * lead);
  });
  // under the lamp
  u.lineCap = 'round';
  for (let i = 0; i < 70; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const a = rnd() * TAU;
    const l = 16 + rnd() * 34;
    const bend = (rnd() - 0.5) * 34;
    u.strokeStyle = FIBRES[Math.floor(rnd() * FIBRES.length)];
    u.globalAlpha = 0.35 + rnd() * 0.45;
    u.lineWidth = 1.8 + rnd() * 1.6;
    u.beginPath();
    u.moveTo(x, y);
    u.quadraticCurveTo(
      x + Math.cos(a) * l * 0.5 - Math.sin(a) * bend,
      y + Math.sin(a) * l * 0.5 + Math.cos(a) * bend,
      x + Math.cos(a) * l,
      y + Math.sin(a) * l,
    );
    u.stroke();
  }
  u.globalAlpha = 1;
  u.textBaseline = 'alphabetic';
  u.textAlign = 'left';
  const missed = !spec.rule;
  spec.code.forEach((l, i) => {
    u.font = `560 38px Sometype`;
    u.fillStyle = l.flaw ? GLOW : '#9a90e8';
    u.globalAlpha = l.flaw ? 1 : 0.7;
    u.fillText(l.text, 110, at + i * lead);
    if (l.flaw) {
      const tw = u.measureText(l.text).width;
      u.strokeStyle = GLOW;
      u.lineWidth = 5;
      u.beginPath();
      for (let x = 0; x <= tw; x += 8) {
        const y = at + i * lead + 14 + 2 * Math.sin(x / 26 + i);
        if (x) u.lineTo(110 + x, y);
        else u.moveTo(110 + x, y);
      }
      u.stroke();
    }
  });
  u.globalAlpha = 1;
  u.fillStyle = missed ? '#8fdcff' : GLOW;
  const y0 = at + spec.code.length * lead + (missed ? 60 : 40);
  if (spec.rule) {
    u.font = '600 34px Sometype';
    u.fillText(spec.rule, 110, y0);
  }
  u.font = 'italic 500 66px Caslon';
  spec.says.forEach((l, i) => {
    u.fillText(l, 110, y0 + (missed ? 0 : 74) + i * 68);
  });
  g.restore();
  u.restore();
}

/** A place on the sheet that nothing is printed in yet. The lamp finds a word there. */
function blank(g, u, spec, X, Y) {
  g.strokeStyle = '#12392f66';
  g.lineWidth = 2.4;
  g.setLineDash([18, 14]);
  g.strokeRect(X + 26, Y + 26, 1148, 748);
  g.setLineDash([]);
  u.textAlign = 'center';
  u.textBaseline = 'middle';
  u.fillStyle = '#8fdcff';
  u.font = 'italic 500 200px Caslon';
  u.fillText(spec.blank, X + 600, Y + 400);
}

/** Notes as they come off the press: uncut, with the printer's marks around them. */
export function printSheet(specs, cols, scale = 1) {
  const w = 1200;
  const h = 800;
  const gap = 34;
  const M = 96;
  const rows = Math.ceil(specs.length / cols);
  const full = [M * 2 + cols * w + (cols - 1) * gap, M * 2 + rows * h + (rows - 1) * gap];
  const ink = layer(Math.round(full[0] * scale), Math.round(full[1] * scale));
  const uv = layer(ink.width, ink.height);
  const g = ink.getContext('2d');
  const u = uv.getContext('2d');
  g.scale(scale, scale);
  u.scale(scale, scale);
  const at = specs.map((s, i) => {
    const x = M + (i % cols) * (w + gap);
    const y = M + Math.floor(i / cols) * (h + gap);
    (s.blank ? blank : stub)(g, u, s, x, y);
    return { id: s.id, x: (x + w * 0.44) / full[0], y: (y + h * 0.53) / full[1] };
  });
  // Crop marks, registration crosses, colour bar.
  g.strokeStyle = '#12392f';
  g.lineWidth = 2;
  const tick = (x0, y0, x1, y1) => {
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  };
  for (let c = 0; c <= cols; c++) {
    const x = M + c * (w + gap) - (c ? gap / 2 : 0) - (c === cols ? -gap / 2 + gap : 0) + (c === cols ? gap / 2 : 0);
    tick(x, 18, x, 62);
    tick(x, full[1] - 62, x, full[1] - 18);
  }
  for (let r = 0; r <= rows; r++) {
    const y = M + r * (h + gap) - (r ? gap / 2 : 0) - (r === rows ? gap / 2 : 0) + (r === rows ? gap / 2 : 0);
    tick(18, y, 62, y);
    tick(full[0] - 62, y, full[0] - 18, y);
  }
  for (const [x, y] of [
    [full[0] / 2 - 340, 42],
    [full[0] / 2 + 340, 42],
  ]) {
    g.beginPath();
    g.arc(x, y, 15, 0, TAU);
    g.stroke();
    tick(x - 26, y, x + 26, y);
    tick(x, y - 26, x, y + 26);
  }
  const bar = [...new Set(specs.flatMap((s) => s.inks ?? []))];
  bar.forEach((c, i) => {
    g.fillStyle = c;
    g.fillRect(full[0] / 2 - (bar.length * 42) / 2 + i * 42, 26, 36, 32);
  });
  g.fillStyle = '#12392f';
  g.font = '500 26px Sometype';
  g.textAlign = 'left';
  g.fillText('PLATE 1  ·  2020 TO 2026  ·  UNCUT', M, full[1] - 34);
  return { ink, uv, at };
}

/** The small rosette in the corner of the page. */
export function printSeal(canvas, address) {
  const g = canvas.getContext('2d');
  const b = bytesOf(address);
  g.strokeStyle = '#12392f';
  g.lineWidth = 1.1;
  rosette(g, canvas.width / 2, canvas.height / 2, canvas.width / 2 - 2, { petals: 9 + (b[0] % 4), inner: 0.16, waves: 3, turns: 10, phase: 0.4 });
}

/** The last sheet: the maker's name in ink, and a line that only the lamp finds. */
export function printMark() {
  const w = 2000;
  const h = 1500;
  const ink = layer(w, h);
  const uv = layer(w, h);
  const g = ink.getContext('2d');
  const u = uv.getContext('2d');
  const rnd = seeded('0x7661756c746c696e74');
  const f = (a) => fountain(g, w, hex('#0f4a3c'), hex('#1d5a86'), a);
  g.strokeStyle = f(0.22);
  g.lineWidth = 1.1;
  for (let y = -80; y < h + 80; y += 11) {
    g.beginPath();
    for (let x = 60; x <= w - 60; x += 10) {
      const v = Math.max(60, Math.min(h - 60, y + 30 * Math.sin((x / w) * TAU * 2 + y / 210) + 8 * Math.sin((x / w) * TAU * 6 - y / 70)));
      if (x > 60) g.lineTo(x, v);
      else g.moveTo(x, v);
    }
    g.stroke();
  }
  const quiet = g.createRadialGradient(w / 2, 1010, 80, w / 2, 1010, 900);
  quiet.addColorStop(0, 'rgba(0,0,0,.95)');
  quiet.addColorStop(0.7, 'rgba(0,0,0,.8)');
  quiet.addColorStop(1, 'rgba(0,0,0,0)');
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.setTransform(1, 0, 0, 0.42, 0, 586);
  g.fillStyle = quiet;
  g.fillRect(0, -900, w, 4000);
  g.restore();
  g.strokeStyle = f(0.9);
  g.lineWidth = 1.6;
  rosette(g, w / 2, 500, 330, { petals: 12, inner: 0.16, waves: 3, turns: 22, phase: 0.4 });
  g.lineWidth = 1.7;
  const band = { waves: 30, strands: 10, beat: 9, phase: 1 };
  const side = { ...band, waves: 22, beat: 7 };
  ribbon(g, 150, 90, w - 150, 90, 28, band);
  ribbon(g, 150, h - 90, w - 150, h - 90, 28, band);
  ribbon(g, 90, 150, 90, h - 150, 28, side);
  ribbon(g, w - 90, 150, w - 90, h - 150, 28, side);
  for (const [x, y] of [
    [90, 90],
    [w - 90, 90],
    [90, h - 90],
    [w - 90, h - 90],
  ])
    rosette(g, x, y, 68, { petals: 9, inner: 0.12, waves: 3, turns: 12, phase: 0.6 });
  g.lineWidth = 3;
  g.strokeRect(50, 50, w - 100, h - 100);
  g.fillStyle = f(1);
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.font = '500 330px Caslon';
  g.fillText('vaultlint', w / 2, 1100);
  u.lineCap = 'round';
  for (let i = 0; i < 210; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const a = rnd() * TAU;
    const l = 14 + rnd() * 34;
    const bend = (rnd() - 0.5) * 34;
    u.strokeStyle = FIBRES[Math.floor(rnd() * FIBRES.length)];
    u.globalAlpha = 0.35 + rnd() * 0.5;
    u.lineWidth = 1.5 + rnd() * 1.6;
    u.beginPath();
    u.moveTo(x, y);
    u.quadraticCurveTo(
      x + Math.cos(a) * l * 0.5 - Math.sin(a) * bend,
      y + Math.sin(a) * l * 0.5 + Math.cos(a) * bend,
      x + Math.cos(a) * l,
      y + Math.sin(a) * l,
    );
    u.stroke();
  }
  u.globalAlpha = 0.55;
  u.strokeStyle = '#4fb7ff';
  u.lineWidth = 2;
  rosette(u, w / 2, 500, 330, { petals: 12, inner: 0.16, waves: 3, turns: 9, phase: 0.4 });
  u.globalAlpha = 1;
  u.fillStyle = GLOW;
  u.textAlign = 'center';
  u.font = 'italic 500 150px Caslon';
  u.fillText('hold yours up to it.', w / 2, 1310);
  return { ink, uv };
}
