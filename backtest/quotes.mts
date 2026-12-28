// Every line of code printed on the website and in the film has to be in the source it is said to come from,
// on the line it is said to be on. Part of: npm run backtest
import { readFileSync } from 'node:fs';
import { HERO, SHEET } from '../site/cases.js';
import { NOTES } from '../promo/film/notes.mjs';
import { source, type Case } from './engine';

const { hacks } = JSON.parse(readFileSync('backtest/cases.json', 'utf8')) as { hacks: Case[] };
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
let wrong = 0;
let read = 0;
for (const note of [HERO, ...SHEET, ...NOTES]) {
  // Notes without a rule carry a sentence, not code. A setting is what the chain answered.
  if (!note.rule || ('setting' in note && note.setting)) continue;
  const from =
    hacks.find((c) => c.address?.toLowerCase() === note.address.toLowerCase()) ??
    hacks.find((c) => note.repo && `${c.repo}@${c.commit?.slice(0, 7)}` === note.repo);
  if (!from) throw new Error(`${note.title} has no case`);
  const files = Object.values((await source(from)).sources).map((s) => ({ all: flat(s).replaceAll('( ', '('), lines: s.split('\n').map(flat) }));
  for (const { n, text } of note.code) {
    const parts = flat(text)
      .split('…')
      .map((p) => p.trim())
      .filter((p) => p.length > 1);
    if (!parts.length && !flat(text)) continue;
    // A lone 0 has to be the whole line.
    if (!parts.length) parts.push(flat(text));
    const whole = parts.length === 1 && parts[0].length === 1;
    if (whole && parts[0] === '…') continue;
    read++;
    const real = n
      ? files.some((f) => parts.every((p) => (whole ? f.lines[Number(n) - 1] === p : f.lines[Number(n) - 1]?.includes(p))))
      : files.some((f) => parts.every((p) => f.all.includes(p)));
    if (real) continue;
    wrong++;
    const at = files.flatMap((f) => f.lines.flatMap((l, i) => (parts.every((p) => l.includes(p)) ? [i + 1] : [])));
    console.log(`${note.title}, line ${n || '?'}: "${text.trim()}" ${at.length ? `is on line ${at.slice(0, 5).join(', ')}` : 'is not in the source'}`);
  }
}
console.log(wrong ? `${wrong} of ${read} quoted lines are not right` : `${read} quoted lines, all of them real`);
process.exitCode = wrong ? 1 : 0;
