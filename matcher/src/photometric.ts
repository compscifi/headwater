import { MATCH_CONFIG } from "./config.ts";
import type { GrayImage } from "./image.ts";

export interface Agreement {
  /** Cells inside the overlap, photo on both sides and textured. */
  cellsCompared: number;
  /** Of those, cells whose aligned pixels correlate (NCC) above the threshold. */
  cellsAgreeing: number;
  /** cellsAgreeing / cellsCompared, 0 when nothing was comparable. */
  agreement: number;
  /** Cells skipped because they touch rendered UI, text, a frame edge or the border on either side. */
  cellsGraphic: number;
  /** Cell side in viral working-image pixels (0 when no cell was photo on both sides). */
  cellPx: number;
}

/** Area-average downsample so the long side is at most `maxSide`. Returns the scale applied. */
export function downsample(img: GrayImage, maxSide: number): { img: GrayImage; scale: number } {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (scale === 1) return { img, scale };
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const sum = new Float64Array(w * h);
  const cnt = new Float64Array(w * h);
  const fx = w / img.width;
  const fy = h / img.height;
  for (let y = 0; y < img.height; y++) {
    const row = Math.min(h - 1, Math.floor(y * fy)) * w;
    for (let x = 0; x < img.width; x++) {
      const o = row + Math.min(w - 1, Math.floor(x * fx));
      sum[o]! += img.data[y * img.width + x]!;
      cnt[o]!++;
    }
  }
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = Math.round(sum[i]! / cnt[i]!);
  return { img: { data, width: w, height: h }, scale: fx };
}

interface BlockMap {
  /** 1 where the block is photographic and so are all eight neighbours (outside the image counts as not). */
  photo: Uint8Array;
  cols: number;
  rows: number;
  block: number;
}

const blockCache = new WeakMap<GrayImage, BlockMap>();

/**
 * Marks the blocks of the full working image that sit inside a photograph.
 * A block looks rendered rather than photographed when most of its pixels
 * sit within one grey level of a single value: UI backgrounds stay that flat
 * through JPEG, while photo regions, even smooth sky, carry grain that
 * spreads them over several values. A block counts as photo only when it and
 * its eight neighbours are all non-flat, so the blocks that straddle a photo's
 * frame (half photo, half app background) never count, and neither does the
 * outermost ring of the image.
 */
export function photoBlocks(img: GrayImage): BlockMap {
  const cached = blockCache.get(img);
  if (cached) return cached;
  const { flatBlockPx: block, flatBlockShare } = MATCH_CONFIG.photometric;
  const cols = Math.ceil(img.width / block);
  const rows = Math.ceil(img.height / block);
  const textured = new Uint8Array(cols * rows);
  const hist = new Uint32Array(258);
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      hist.fill(0);
      const y1 = Math.min(img.height, (by + 1) * block);
      const x1 = Math.min(img.width, (bx + 1) * block);
      for (let y = by * block; y < y1; y++) {
        for (let x = bx * block; x < x1; x++) hist[img.data[y * img.width + x]! + 1]!++;
      }
      let best = 0;
      for (let v = 1; v <= 256; v++) best = Math.max(best, hist[v - 1]! + hist[v]! + hist[v + 1]!);
      const n = (y1 - by * block) * (x1 - bx * block);
      textured[by * cols + bx] = best >= flatBlockShare * n ? 0 : 1;
    }
  }
  const photo = new Uint8Array(cols * rows);
  for (let by = 1; by < rows - 1; by++) {
    for (let bx = 1; bx < cols - 1; bx++) {
      let all = 1;
      for (let dy = -1; dy <= 1 && all; dy++) for (let dx = -1; dx <= 1; dx++) all &= textured[(by + dy) * cols + bx + dx]!;
      photo[by * cols + bx] = all;
    }
  }
  const map = { photo, cols, rows, block };
  blockCache.set(img, map);
  return map;
}

/** Bounding box [x0, y0, x1, y1] of the image's photo blocks, in working-image pixels, or null when it has none. */
export function photoBounds(img: GrayImage): [number, number, number, number] | null {
  const m = photoBlocks(img);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let by = 0; by < m.rows; by++) {
    for (let bx = 0; bx < m.cols; bx++) {
      if (!m.photo[by * m.cols + bx]) continue;
      x0 = Math.min(x0, bx * m.block);
      y0 = Math.min(y0, by * m.block);
      x1 = Math.max(x1, (bx + 1) * m.block);
      y1 = Math.max(y1, (by + 1) * m.block);
    }
  }
  return x1 > x0 ? [x0, y0, x1, y1] : null;
}

const isPhoto = (m: BlockMap, x: number, y: number) => {
  const bx = Math.floor(x / m.block);
  const by = Math.floor(y / m.block);
  return bx >= 0 && by >= 0 && bx < m.cols && by < m.rows && m.photo[by * m.cols + bx] === 1;
};

/**
 * Photometric check after geometric alignment, over photo pixels only.
 *
 * Cells are square tiles of whole blocks (blocks of `flatBlockPx` in the
 * viral working image), sized so the region that is photo on both sides
 * holds about `targetCells` of them. A cell is scored only when every block
 * in it is photo on the viral side and every sample, mapped through the
 * homography, lands on photo blocks of the candidate. A cell that touches
 * app chrome, text, a frame edge or the image border on either side is never
 * scored. That matters because "same photo inside two different apps'
 * chrome" (a copy) and "same chrome around two different photos" (not a
 * copy) are geometric mirror images; only the photo cells tell them apart,
 * and a cell that straddles the frame edge would let the shared border vote.
 *
 * Both images are area-averaged first so each cell is about `cellSamples`
 * samples across (the candidate at the matching density), each viral sample
 * is mapped into the candidate and sampled bilinearly, and each cell is
 * scored by normalised cross-correlation. A real copy agrees on nearly every
 * photo cell it overlaps; shared chrome around different photos does not.
 */
export function photometricAgreement(viralFull: GrayImage, candidateFull: GrayImage, hFull: number[]): Agreement {
  const { targetCells, cellSamples, minCellStd, minCellNcc } = MATCH_CONFIG.photometric;
  const mapA = photoBlocks(viralFull);
  const mapB = photoBlocks(candidateFull);
  const block = mapA.block;
  const project = (x: number, y: number): [number, number] => {
    const w = hFull[6]! * x + hFull[7]! * y + hFull[8]!;
    return [(hFull[0]! * x + hFull[1]! * y + hFull[2]!) / w, (hFull[3]! * x + hFull[4]! * y + hFull[5]!) / w];
  };

  // Viral blocks that are photo here and whose corners and centre land on candidate photo.
  const both = new Uint8Array(mapA.cols * mapA.rows);
  let bothCount = 0;
  for (let by = 0; by < mapA.rows; by++) {
    for (let bx = 0; bx < mapA.cols; bx++) {
      if (!mapA.photo[by * mapA.cols + bx]) continue;
      const x0 = bx * block;
      const y0 = by * block;
      const probes: [number, number][] = [[x0, y0], [x0 + block, y0], [x0, y0 + block], [x0 + block, y0 + block], [x0 + block / 2, y0 + block / 2]];
      if (probes.every(([x, y]) => isPhoto(mapB, ...project(x, y)))) {
        both[by * mapA.cols + bx] = 1;
        bothCount++;
      }
    }
  }
  if (bothCount === 0) return { cellsCompared: 0, cellsAgreeing: 0, agreement: 0, cellsGraphic: 0, cellPx: 0 };

  const k = Math.max(1, Math.round(Math.sqrt(bothCount / targetCells)));
  const cellPx = k * block;
  const cols = Math.floor(mapA.cols / k);
  const rows = Math.floor(mapA.rows / k);
  const scored = new Uint8Array(cols * rows);
  let cellsGraphic = 0;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let n = 0;
      for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) n += both[(cy * k + dy) * mapA.cols + cx * k + dx]!;
      if (n === k * k) scored[cy * cols + cx] = 1;
      else if (n > 0) cellsGraphic++;
    }
  }

  // Sample so a cell is about cellSamples across, both images at the same
  // density in viral pixels and never finer than the coarser of the two.
  const linear = Math.sqrt(Math.abs(hFull[0]! * hFull[4]! - hFull[1]! * hFull[3]!));
  const density = Math.min(1, cellSamples / cellPx, linear);
  const { img: viral, scale: sv } = downsample(viralFull, Math.max(viralFull.width, viralFull.height) * density);
  const { img: candidate, scale: sc } = downsample(candidateFull, Math.max(candidateFull.width, candidateFull.height) * (density / linear));
  // H' = S_c * H * S_v^-1, with S = diag(s, s, 1).
  const h = [
    (hFull[0]! * sc) / sv, (hFull[1]! * sc) / sv, hFull[2]! * sc,
    (hFull[3]! * sc) / sv, (hFull[4]! * sc) / sv, hFull[5]! * sc,
    hFull[6]! / sv, hFull[7]! / sv, hFull[8]!,
  ] as const;

  const n = cols * rows;
  const count = new Float64Array(n);
  const sa = new Float64Array(n);
  const sb = new Float64Array(n);
  const saa = new Float64Array(n);
  const sbb = new Float64Array(n);
  const sab = new Float64Array(n);
  const spoiled = new Uint8Array(n);
  const cw = candidate.width;
  const ch = candidate.height;
  const cd = candidate.data;
  for (let y = 0; y < viral.height; y++) {
    const py = y + 0.5;
    const row = Math.floor(py / sv / cellPx);
    if (row >= rows) continue;
    for (let x = 0; x < viral.width; x++) {
      const px = x + 0.5;
      const col = Math.floor(px / sv / cellPx);
      if (col >= cols) continue;
      const cell = row * cols + col;
      if (!scored[cell] || spoiled[cell]) continue;
      const w = h[6] * px + h[7] * py + h[8];
      const u = (h[0] * px + h[1] * py + h[2]) / w - 0.5;
      const v = (h[3] * px + h[4] * py + h[5]) / w - 0.5;
      if (!(u >= 0 && v >= 0 && u <= cw - 1 && v <= ch - 1) || !isPhoto(mapB, (u + 0.5) / sc, (v + 0.5) / sc)) {
        spoiled[cell] = 1;
        continue;
      }
      const u0 = Math.min(cw - 2, Math.floor(u));
      const v0 = Math.min(ch - 2, Math.floor(v));
      const fu = u - u0;
      const fv = v - v0;
      const i = v0 * cw + u0;
      const b = (cd[i]! * (1 - fu) + cd[i + 1]! * fu) * (1 - fv) + (cd[i + cw]! * (1 - fu) + cd[i + cw + 1]! * fu) * fv;
      const a = viral.data[y * viral.width + x]!;
      count[cell]!++;
      sa[cell]! += a;
      sb[cell]! += b;
      saa[cell]! += a * a;
      sbb[cell]! += b * b;
      sab[cell]! += a * b;
    }
  }

  let cellsCompared = 0;
  let cellsAgreeing = 0;
  for (let c = 0; c < n; c++) {
    if (!scored[c]) continue;
    if (spoiled[c]) {
      cellsGraphic++;
      continue;
    }
    const m = count[c]!;
    if (m === 0) continue;
    const ma = sa[c]! / m;
    const mb = sb[c]! / m;
    const va = saa[c]! / m - ma * ma;
    const vb = sbb[c]! / m - mb * mb;
    if (va < minCellStd ** 2 || vb < minCellStd ** 2) continue;
    cellsCompared++;
    const ncc = (sab[c]! / m - ma * mb) / Math.sqrt(va * vb);
    if (ncc >= minCellNcc) cellsAgreeing++;
  }
  return { cellsCompared, cellsAgreeing, agreement: cellsCompared ? cellsAgreeing / cellsCompared : 0, cellsGraphic, cellPx };
}

export interface FineAgreement {
  /** Cells textured on at least one side and inside the overlap. */
  cellsCompared: number;
  /** Of those, cells whose aligned pixels correlate below the threshold (or are flat on one side only). */
  cellsDisagreeing: number;
  /** Largest 4-connected group of disagreeing cells. */
  largestCluster: number;
  /** Long side, in pixels, of the viral image at the comparison scale. */
  side: number;
}

function boxBlur3(img: GrayImage): GrayImage {
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          s += data[yy * w + xx]!;
          n++;
        }
      }
      out[y * w + x] = Math.round(s / n);
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * Strict check for the near-duplicate (hash) path. Both images are brought
 * to the same pixel density (never finer than the coarser of the two) and
 * lightly blurred, the candidate is warped onto the viral image, and every
 * fixed-size cell that is textured on either side is scored, rendered text
 * and UI included. A real re-encode or resize agrees almost everywhere; a
 * shared template around a different photo disagrees on the photo's cells.
 */
export function fineAgreement(viralFull: GrayImage, candidateFull: GrayImage, hFull: number[]): FineAgreement {
  const { maxSide, cellPx, minCellStd, minCellNcc } = MATCH_CONFIG.fine;
  const viralLong = Math.max(viralFull.width, viralFull.height);
  const candLong = Math.max(candidateFull.width, candidateFull.height);
  const scale = Math.sqrt(Math.abs(hFull[0]! * hFull[4]! - hFull[1]! * hFull[3]!));
  const side = Math.max(cellPx, Math.round(Math.min(maxSide, viralLong * Math.min(1, scale))));
  const vDown = downsample(viralFull, side);
  const cDown = downsample(candidateFull, Math.max(1, Math.round(Math.min(candLong, (side / viralLong) * scale * candLong))));
  const viral = boxBlur3(vDown.img);
  const candidate = boxBlur3(cDown.img);
  const sv = vDown.scale;
  const sc = cDown.scale;
  const h = [
    (hFull[0]! * sc) / sv, (hFull[1]! * sc) / sv, hFull[2]! * sc,
    (hFull[3]! * sc) / sv, (hFull[4]! * sc) / sv, hFull[5]! * sc,
    hFull[6]! / sv, hFull[7]! / sv, hFull[8]!,
  ] as const;

  const cols = Math.floor(viral.width / cellPx);
  const rows = Math.floor(viral.height / cellPx);
  const cw = candidate.width;
  const ch = candidate.height;
  const cd = candidate.data;
  const disagree = new Uint8Array(cols * rows);
  let cellsCompared = 0;
  let cellsDisagreeing = 0;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let n = 0;
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let y = cy * cellPx; y < (cy + 1) * cellPx; y++) {
        const py = y + 0.5;
        for (let x = cx * cellPx; x < (cx + 1) * cellPx; x++) {
          const px = x + 0.5;
          const w = h[6] * px + h[7] * py + h[8];
          const u = (h[0] * px + h[1] * py + h[2]) / w - 0.5;
          const v = (h[3] * px + h[4] * py + h[5]) / w - 0.5;
          if (!(u >= 0 && v >= 0 && u <= cw - 1 && v <= ch - 1)) continue;
          const u0 = Math.min(cw - 2, Math.floor(u));
          const v0 = Math.min(ch - 2, Math.floor(v));
          const fu = u - u0;
          const fv = v - v0;
          const i = v0 * cw + u0;
          const b = (cd[i]! * (1 - fu) + cd[i + 1]! * fu) * (1 - fv) + (cd[i + cw]! * (1 - fu) + cd[i + cw + 1]! * fu) * fv;
          const a = viral.data[y * viral.width + x]!;
          n++;
          sa += a;
          sb += b;
          saa += a * a;
          sbb += b * b;
          sab += a * b;
        }
      }
      if (n < MATCH_CONFIG.fine.minCellCoverage * cellPx * cellPx) continue;
      const ma = sa / n;
      const mb = sb / n;
      const va = Math.max(0, saa / n - ma * ma);
      const vb = Math.max(0, sbb / n - mb * mb);
      if (Math.max(va, vb) < minCellStd ** 2) continue;
      cellsCompared++;
      const ncc = Math.min(va, vb) < 1e-6 ? 0 : (sab / n - ma * mb) / Math.sqrt(va * vb);
      if (ncc < minCellNcc) {
        cellsDisagreeing++;
        disagree[cy * cols + cx] = 1;
      }
    }
  }
  return { cellsCompared, cellsDisagreeing, largestCluster: largestCluster(disagree, cols, rows), side };
}

function largestCluster(mask: Uint8Array, cols: number, rows: number): number {
  const seen = new Uint8Array(mask.length);
  let best = 0;
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    seen[start] = 1;
    stack.push(start);
    let size = 0;
    while (stack.length) {
      const k = stack.pop()!;
      size++;
      const x = k % cols;
      const y = (k - x) / cols;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const nk = ny * cols + nx;
        if (mask[nk] && !seen[nk]) {
          seen[nk] = 1;
          stack.push(nk);
        }
      }
    }
    best = Math.max(best, size);
  }
  return best;
}
