import { MATCH_CONFIG } from "./config.ts";

const cosineCache = new Map<number, Float64Array>();

/** Orthonormal DCT-II basis, row k holds cos(pi * (2n + 1) * k / 2N) scaled. */
function dctMatrix(n: number): Float64Array {
  const cached = cosineCache.get(n);
  if (cached) return cached;
  const m = new Float64Array(n * n);
  for (let k = 0; k < n; k++) {
    const scale = k === 0 ? Math.sqrt(1 / n) : Math.sqrt(2 / n);
    for (let i = 0; i < n; i++) {
      m[k * n + i] = scale * Math.cos((Math.PI * (2 * i + 1) * k) / (2 * n));
    }
  }
  cosineCache.set(n, m);
  return m;
}

/**
 * pHash of a size x size grayscale image (row-major bytes): the 2-D DCT's
 * low-frequency `lowFreq` x `lowFreq` block, one bit per coefficient, set
 * when the coefficient is above the median of the block's AC coefficients.
 */
export function phashFromGray(
  pixels: Uint8Array,
  size: number = MATCH_CONFIG.hash.phashSize,
  lowFreq: number = MATCH_CONFIG.hash.phashLowFreq,
): bigint {
  if (pixels.length !== size * size) {
    throw new Error(`phash expects ${size}x${size} pixels, got ${pixels.length}`);
  }
  const c = dctMatrix(size);
  // Only the first `lowFreq` rows and columns of C * X * C^T are needed.
  const rowPass = new Float64Array(lowFreq * size);
  for (let k = 0; k < lowFreq; k++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let y = 0; y < size; y++) sum += c[k * size + y]! * pixels[y * size + x]!;
      rowPass[k * size + x] = sum;
    }
  }
  const coeffs = new Float64Array(lowFreq * lowFreq);
  for (let k = 0; k < lowFreq; k++) {
    for (let l = 0; l < lowFreq; l++) {
      let sum = 0;
      for (let x = 0; x < size; x++) sum += rowPass[k * size + x]! * c[l * size + x]!;
      coeffs[k * lowFreq + l] = sum;
    }
  }
  // The DC coefficient is mean brightness, not structure: it is left out of
  // the median and its bit is always 0, as in the standard pHash.
  const ac = Float64Array.from(coeffs.subarray(1)).sort();
  const median = ac[(ac.length - 1) / 2]!;
  coeffs[0] = -Infinity;
  return bitsToBigint(coeffs, (v) => v > median);
}

/** dHash of a (height) x (height + 1) grayscale image: bit set when the right neighbour is brighter. */
export function dhashFromGray(
  pixels: Uint8Array,
  width: number = MATCH_CONFIG.hash.dhashWidth,
  height: number = MATCH_CONFIG.hash.dhashHeight,
): bigint {
  if (pixels.length !== width * height) {
    throw new Error(`dhash expects ${width}x${height} pixels, got ${pixels.length}`);
  }
  const diffs = new Int16Array((width - 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      diffs[y * (width - 1) + x] = pixels[y * width + x + 1]! - pixels[y * width + x]!;
    }
  }
  return bitsToBigint(diffs, (v) => v > 0);
}

function bitsToBigint<T extends ArrayLike<number>>(values: T, test: (v: number) => boolean): bigint {
  let out = 0n;
  for (let i = 0; i < values.length; i++) out = (out << 1n) | (test(values[i]!) ? 1n : 0n);
  return out;
}

export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x) {
    x &= x - 1n;
    count++;
  }
  return count;
}

export function hashToHex(h: bigint): string {
  return h.toString(16).padStart(16, "0");
}
