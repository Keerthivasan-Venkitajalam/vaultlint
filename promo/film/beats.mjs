// When everything happens, in seconds. The picture and the sound both read this.
export const FPS = 30;

/** Scenes: where each one starts. The lamp blinks off between two of them, and the next thing is on the table. */
export const S = { day: 0, dark: 5.0, sheet: 20.2, check: 37.6, standing: 50.4, honest: 60.4, mark: 70.4 };
const LAST = 80.5;

/**
 * Speech needs longer than a picture does. Where the lamp rests on something, the story slows down until the sentence
 * is over: [second in the story, second in the film]. Every other time in this file is a second in the story.
 */
const PACE = [
  [0, 0],
  [18.9, 18.9],
  [20.0, 20.85],
  [27.1, 27.95],
  [28.7, 30.55],
  [30.9, 32.75],
  [32.3, 35.35],
  [LAST, 83.55],
];
const between = (x, from, to) => {
  let i = 1;
  while (i < PACE.length - 1 && x > PACE[i][from]) i++;
  const [a, b] = [PACE[i - 1], PACE[i]];
  return a[to] + ((x - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
};
export const film = (story) => between(story, 0, 1);
export const story = (film) => between(film, 1, 0);
export const END = film(LAST);

/** The light switch, the lamp coming on, and the lamp going out. */
export const SWITCH = [5.0, 75.8];
export const LAMP = [
  [5.8, 20.0],
  [20.45, 37.4],
  [44.2, 50.2],
  [50.7, 60.2],
  [60.7, 70.2],
  [70.9, 76.1],
];
/** Paper arriving. */
export const LAND = [0.7, 42.4, 70.8];
/** Lines that start to glow. */
export const GLOWS = [10.5, 13.2, 15.7, 21.4, 24.3, 27.2, 30.4, 46.0, 48.0, 58.2, 72.9];
/** The press printing the note that somebody asked for, and the keys of the address going in. */
export const PRESS = [42.4, 43.9];
export const KEYS = [39.1, 40.7];
export const CLICK = 41.1;

/** What is written in the picture: [from, to, lines, style, small print]. */
export const SAYS = [
  [0.1, 3.75, ['every vault looks', 'fine in daylight.'], 'huge day'],
  [3.85, 6.9, ['so turn it off.'], 'huge'],
  [7.2, 9.7, ['a real vault,', 'april 2026.'], ''],
  [9.9, 12.3, ['it burns the', 'owner’s shares.'], ''],
  [12.5, 14.8, ['it pays whoever', 'you name.'], ''],
  [15.0, 17.6, ['it never asks', 'who is calling.'], 'lit'],
  [17.8, 20.0, ['$399,000 left', 'that way.'], ''],
  [20.6, 23.3, ['$130 million'], 'big', 'cream, october 2021'],
  [23.5, 26.2, ['$9.6 million'], 'big', 'resupply, june 2025'],
  [26.4, 29.1, ['$27 million of', 'shares, for free'], '', 'meta pool, june 2025'],
  [29.4, 32.2, ['28 robbed vaults.', 'the cause glows in 22.'], ''],
  [32.4, 34.9, ['most of them it', 'learned afterwards.'], ''],
  [35.1, 37.4, ['6 stay dark.'], 'cold'],
  [37.8, 42.2, ['yours is live?', 'paste its address.'], 'day'],
  [42.4, 44.9, ['your browser reads', 'the code,'], 'day'],
  [45.0, 50.2, ['checks the settings, and', 'prints what it finds.'], 'day'],
  [50.8, 54.2, ['22 vaults that', 'nobody has drained.'], ''],
  [54.4, 57.4, ['nothing serious', 'in twenty.'], 'cold'],
  [57.6, 60.2, ['two are worth', 'a look.'], 'lit'],
  [60.9, 63.0, ['it knows most', 'old mistakes.'], ''],
  [63.2, 66.8, ['a new one can slip past.', 'so can a stolen key.'], ''],
  [67.0, 70.2, ['dark is not the', 'same as safe.'], 'cold'],
];
