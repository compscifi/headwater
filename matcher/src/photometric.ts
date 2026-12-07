import { MATCH_CONFIG } from "./config.ts";
import type { GrayImage } from "./image.ts";

export interface Agreement {
  /** Grid cells inside the overlap, textured and photographic on both sides. */
  cellsCompared: number;
  /** Of those, cells whose aligned pixels correlate (NCC) above the threshold. */
  cellsAgreeing: number;
  /** cellsAgreeing / cellsCompared, 0 when nothing was comparable. */
  agreement: number;
  /** Textured cells skipped because one side is rendered UI or text, not photo. */
  cellsGraphic: number;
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
  flat: Uint8Array;
  cols: number;
  block: number;
}

/**
 * Marks blocks of the full working image that look rendered rather than
 * photographed: most pixels sit within one grey level of a single value.
 * UI backgrounds stay that flat through JPEG; photo regions, even smooth
 * sky, carry grain that spreads them over several values.
 */
export function flatBlocks(img: GrayImage): BlockMap {
  const { flatBlockPx: block, flatBlockShare } = MATCH_CONFIG.photometric;
  const cols = Math.ceil(img.width / block);
  const rows = Math.ceil(img.height / block);
  const flat = new Uint8Array(cols * rows);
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
      flat[by * cols + bx] = best >= flatBlockShare * n ? 1 : 0;
    }
  }
  return { flat, cols, block };
}

const isFlat = (m: BlockMap, x: number, y: number) => m.flat[Math.floor(y / m.block) * m.cols + Math.floor(x / m.block)] === 1;

/**
 * Photometric check after geometric alignment. Both images are area-averaged
 * down to a small size (so JPEG grain and resampling of fine texture do not
 * count), each viral pixel is mapped through the homography into the
 * candidate and sampled bilinearly, and the overlap is cut into a grid whose
 * cells are scored by normalised cross-correlation.
 *
 * Cells that are flat, or mostly rendered UI and text on either side, are not
 * scored. "Same photo inside two different apps' chrome" and "same chrome
 * around two different photos" are geometric mirror images; only the photo
 * cells tell them apart. A real copy agrees on nearly every photo cell it
 * overlaps; shared chrome around different photos disagrees on them.
 */
export function photometricAgreement(viralFull: GrayImage, candidateFull: GrayImage, hFull: number[]): Agreement {
  const { maxSide, gridCells, minCellCoverage, minCellStd, minCellNcc, maxGraphicShare } = MATCH_CONFIG.photometric;
  const { img: viral, scale: sv } = downsample(viralFull, maxSide);
  const { img: candidate, scale: sc } = downsample(candidateFull, maxSide);
  const flatA = flatBlocks(viralFull);
  const flatB = flatBlocks(candidateFull);
  // H' = S_c * H * S_v^-1, with S = diag(s, s, 1).
  const h = [
    (hFull[0]! * sc) / sv, (hFull[1]! * sc) / sv, hFull[2]! * sc,
    (hFull[3]! * sc) / sv, (hFull[4]! * sc) / sv, hFull[5]! * sc,
    hFull[6]! / sv, hFull[7]! / sv, hFull[8]!,
  ] as const;

  const cellW = viral.width / gridCells;
  const cellH = viral.height / gridCells;
  const n = gridCells * gridCells;
  const count = new Float64Array(n);
  const total = new Float64Array(n);
  const graphic = new Float64Array(n);
  const sa = new Float64Array(n);
  const sb = new Float64Array(n);
  const saa = new Float64Array(n);
  const sbb = new Float64Array(n);
  const sab = new Float64Array(n);
  const cw = candidate.width;
  const ch = candidate.height;
  const cd = candidate.data;

  for (let y = 0; y < viral.height; y++) {
    const row = Math.min(gridCells - 1, Math.floor(y / cellH));
    const py = y + 0.5;
    for (let x = 0; x < viral.width; x++) {
      const cell = row * gridCells + Math.min(gridCells - 1, Math.floor(x / cellW));
      total[cell]!++;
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
      const b =
        (cd[i]! * (1 - fu) + cd[i + 1]! * fu) * (1 - fv) + (cd[i + cw]! * (1 - fu) + cd[i + cw + 1]! * fu) * fv;
      const a = viral.data[y * viral.width + x]!;
      count[cell]!++;
      sa[cell]! += a;
      sb[cell]! += b;
      saa[cell]! += a * a;
      sbb[cell]! += b * b;
      sab[cell]! += a * b;
      if (isFlat(flatA, px / sv, py / sv) || isFlat(flatB, (u + 0.5) / sc, (v + 0.5) / sc)) graphic[cell]!++;
    }
  }

  let cellsCompared = 0;
  let cellsAgreeing = 0;
  let cellsGraphic = 0;
  for (let c = 0; c < n; c++) {
    const k = count[c]!;
    if (k === 0 || k < minCellCoverage * total[c]!) continue;
    const ma = sa[c]! / k;
    const mb = sb[c]! / k;
    const va = saa[c]! / k - ma * ma;
    const vb = sbb[c]! / k - mb * mb;
    if (va < minCellStd ** 2 || vb < minCellStd ** 2) continue;
    if (graphic[c]! > maxGraphicShare * k) {
      cellsGraphic++;
      continue;
    }
    cellsCompared++;
    const ncc = (sab[c]! / k - ma * mb) / Math.sqrt(va * vb);
    if (ncc >= minCellNcc) cellsAgreeing++;
  }
  return { cellsCompared, cellsAgreeing, agreement: cellsCompared ? cellsAgreeing / cellsCompared : 0, cellsGraphic };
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
      if (n < MATCH_CONFIG.photometric.minCellCoverage * cellPx * cellPx) continue;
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
