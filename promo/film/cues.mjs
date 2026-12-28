// Which part of the reading goes where: seconds in voice/take-2.mp3, and the moment in the film.
import { film } from './beats.mjs';
export const FILE = 'take-2.mp3';
// take-2 was read when vaultlint caught fifteen. The sentences that changed since are only on the screen until they are
// read again: the count, how many stay dark, what the browser does, and the two about what it can miss.
export const CUES = [
  { from: 0.05, to: 2.06, at: 0.6, says: 'every vault looks fine in daylight.' },
  { from: 2.32, to: 3.43, at: 3.95, says: 'so turn it off.' },
  { from: 3.86, to: 6.92, at: film(7.25), says: 'a real vault. april, twenty twenty-six.' },
  { from: 7.29, to: 10.38, at: film(10.45), says: 'it burns the owner’s shares, and pays whoever you name.' },
  { from: 10.62, to: 12.54, at: film(15.1), says: 'it never asks who is calling.' },
  { from: 12.87, to: 15.93, at: film(17.8), says: 'three hundred ninety-nine thousand dollars left that way.' },
  { from: 16.33, to: 18.8, at: film(20.6) + 0.1, says: 'cream. a hundred and thirty million.' },
  { from: 19.16, to: 21.64, at: film(23.5) + 0.1, says: 'resupply. nine point six million.' },
  { from: 22.01, to: 25.69, at: film(26.4) + 0.1, says: 'meta pool. twenty-seven million in shares, for free.' },
  { from: 26.07, to: 27.85, at: film(29.4) + 0.05, says: 'twenty-eight robbed vaults.' },
  { from: 30.43, to: 32.4, at: film(32.4) + 0.1, says: 'most of them, it learned afterwards.' },
  { from: 34.84, to: 36.16, at: film(37.8) + 0.1, says: 'yours is already live?' },
  { from: 36.43, to: 37.4, at: film(39.5), says: 'paste its address.' },
  { from: 41.02, to: 44.09, at: film(50.8) + 0.1, says: 'then, twenty-two vaults that nobody has drained.' },
  { from: 44.36, to: 45.79, at: film(54.4) + 0.1, says: 'nothing serious in twenty.' },
  { from: 46.05, to: 47.24, at: film(57.6) + 0.1, says: 'two are worth a look.' },
  { from: 51.76, to: 53.91, at: film(67) + 0.1, says: 'dark is not the same as safe.' },
  { from: 54.19, to: 54.93, at: film(76.75), says: 'vaultlint.' },
  { from: 55.2, to: 56.26, at: film(77.95), says: 'hold yours up to it.' },
];
