// Keccak-256, for function selectors and storage slots. Node and browsers only have SHA-3, which pads differently.

const MASK = (1n << 64n) - 1n;
const rotate = (x: bigint, by: number) => ((x << BigInt(by)) | (x >> BigInt(64 - by))) & MASK;

const ROUNDS: bigint[] = [];
const SHIFTS: number[] = [];
{
  // Both tables follow from the definition, which is shorter than writing them out.
  let lfsr = 1;
  for (let round = 0; round < 24; round++) {
    let c = 0n;
    for (let j = 0; j < 7; j++) {
      if (lfsr & 1) c |= 1n << BigInt((1 << j) - 1);
      lfsr = lfsr & 0x80 ? (lfsr << 1) ^ 0x171 : lfsr << 1;
    }
    ROUNDS.push(c);
  }
  let [x, y] = [1, 0];
  for (let t = 0; t < 24; t++) {
    SHIFTS[x + 5 * y] = (((t + 1) * (t + 2)) / 2) % 64;
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
  SHIFTS[0] = 0;
}

function permute(a: bigint[]): void {
  for (const constant of ROUNDS) {
    const c = [0, 1, 2, 3, 4].map((x) => a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20]);
    for (let i = 0; i < 25; i++) a[i] ^= c[(i + 4) % 5] ^ rotate(c[(i + 1) % 5], 1);
    const b: bigint[] = [];
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotate(a[x + 5 * y], SHIFTS[x + 5 * y]);
    for (let i = 0; i < 25; i++) a[i] = b[i] ^ (~b[i % 5 === 4 ? i - 4 : i + 1] & MASK & b[i % 5 >= 3 ? i - 3 : i + 2]);
    a[0] ^= constant;
  }
}

/** The hash of some bytes, as a number. */
export function keccak(bytes: Uint8Array): bigint {
  const RATE = 136;
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / RATE) * RATE);
  padded.set(bytes);
  padded[bytes.length] = 1;
  padded[padded.length - 1] |= 0x80;
  const a = Array<bigint>(25).fill(0n);
  for (let at = 0; at < padded.length; at += RATE) {
    for (let i = 0; i < RATE; i++) a[i >> 3] ^= BigInt(padded[at + i]) << BigInt(8 * (i & 7));
    permute(a);
  }
  let out = 0n;
  for (let i = 0; i < 32; i++) out = (out << 8n) | ((a[i >> 3] >> BigInt(8 * (i & 7))) & 255n);
  return out;
}

/** "transfer(address,uint256)" → "0xa9059cbb" */
export const selector = (signature: string) => `0x${(keccak(new TextEncoder().encode(signature)) >> 224n).toString(16).padStart(8, '0')}`;

/** 32 bytes per number, as hexadecimal without 0x. */
export const words = (...values: bigint[]) => values.map((v) => (v & ((1n << 256n) - 1n)).toString(16).padStart(64, '0')).join('');

/** The hash of one or more 32-byte words: where a mapping keeps its values. */
export const keccakWords = (...values: bigint[]) => keccak(Uint8Array.from(words(...values).match(/../g) ?? [], (h) => Number.parseInt(h, 16)));
