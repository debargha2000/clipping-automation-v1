/**
 * True 2D DCT-II perceptual hash computation over 32x32 grayscale frames -> 8x8 low-frequency 64-bit hash.
 */

const N = 32;
const COS_TABLE = Array.from({ length: N }, (_, u) =>
  Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N))),
);

export function computeFramePHash(pngBuffer, extractPixelsFn) {
  const pixels = extractPixelsFn(pngBuffer);
  if (!pixels || pixels.length !== N * N) return '0'.repeat(16);

  // Separable 2D DCT on first 9x9 low-frequency grid (rows/cols 0..8)
  const size = 9;
  const rowDct = Array.from({ length: N }, () => new Float64Array(size));
  for (let y = 0; y < N; y++) {
    for (let u = 0; u < size; u++) {
      let sum = 0;
      const cu = u === 0 ? Math.SQRT1_2 : 1;
      for (let x = 0; x < N; x++) sum += pixels[y * N + x] * COS_TABLE[u][x];
      rowDct[y][u] = sum * cu * 0.25;
    }
  }

  // Extract top-left 8x8 excluding DC [0,0], shifting AC window to 1..8 / 0..7 -> exact 64 bits
  const ac = [];
  for (let v = 0; v < 8; v++) {
    const cv = v === 0 ? Math.SQRT1_2 : 1;
    for (let u = 0; u < 8; u++) {
      const col = v === 0 && u === 0 ? 8 : u;
      let sum = 0;
      for (let y = 0; y < N; y++) sum += rowDct[y][col] * COS_TABLE[v][y];
      ac.push(sum * cv * 0.25);
    }
  }

  const sorted = [...ac].sort((a, b) => a - b);
  const median = (sorted[31] + sorted[32]) / 2;
  let hash = 0n;
  for (let i = 0; i < 64; i++) {
    hash = (hash << 1n) | (ac[i] > median ? 1n : 0n);
  }
  return hash.toString(16).padStart(16, '0');
}

export function combineHashes(hashes) {
  if (!hashes || hashes.length === 0) return '0'.repeat(16);
  if (hashes.length === 1) return hashes[0];
  const bigInts = hashes.map(h => BigInt(`0x${h}`));
  let combined = 0n;
  for (let bit = 63; bit >= 0; bit--) {
    let ones = 0;
    for (const bi of bigInts) {
      if ((bi >> BigInt(bit)) & 1n) ones++;
    }
    combined = (combined << 1n) | (ones > bigInts.length / 2 ? 1n : 0n);
  }
  return combined.toString(16).padStart(16, '0');
}
