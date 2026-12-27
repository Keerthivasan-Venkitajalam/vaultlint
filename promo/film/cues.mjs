// Which part of the reading goes where: seconds in voice/take-2.mp3, and the moment in the film.
import { film } from './beats.mjs';
export const FILE = 'take-2.mp3';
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
  { from: 26.07, to: 30.11, at: film(29.4) + 0.05, says: 'twenty-eight robbed vaults. the cause glows in fifteen.' },
  { from: 30.43, to: 32.4, at: film(32.4) + 0.1, says: 'most of them, it learned afterwards.' },
  { from: 32.67, to: 34.49, at: film(35.1) + 0.1, says: 'thirteen stay dark.' },
  { from: 34.84, to: 36.16, at: film(37.8) + 0.1, says: 'yours is already live?' },
  { from: 36.43, to: 37.4, at: film(39.5), says: 'paste its address.' },
  { from: 37.57, to: 40.74, at: film(43.35), says: 'your browser reads the source, and prints what it finds.' },
  { from: 41.02, to: 44.09, at: film(50.8) + 0.1, says: 'then, twenty-two vaults that nobody has drained.' },
  { from: 44.36, to: 45.79, at: film(54.4) + 0.1, says: 'nothing serious in twenty.' },
  { from: 46.05, to: 47.24, at: film(57.6) + 0.1, says: 'two are worth a look.' },
  { from: 47.55, to: 48.53, at: film(60.9) + 0.1, says: 'it reads code.' },
  { from: 48.7, to: 51.43, at: film(63.2) + 0.1, says: 'it can’t see a bad setting, or a stolen key.' },
  { from: 51.76, to: 53.91, at: film(67) + 0.1, says: 'dark is not the same as safe.' },
  { from: 54.19, to: 54.93, at: film(76.75), says: 'vaultlint.' },
  { from: 55.2, to: 56.26, at: film(77.95), says: 'hold yours up to it.' },
];
