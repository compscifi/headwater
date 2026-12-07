import { MATCH_CONFIG } from "./config.ts";
import type { GrayImage } from "./image.ts";
import { loadOpenCv, type CvKeyPoint, type CvMat, type CvVector } from "./opencv.ts";
import { photoBounds, photometricAgreement, type Agreement } from "./photometric.ts";

export interface KeypointResult {
  keypointsViral: number;
  keypointsCandidate: number;
  /** Matches surviving the ratio test. */
  goodMatches: number;
  inliers: number;
  /** inliers / goodMatches, 0 when there are no good matches. */
  inlierRatio: number;
  /** Bounding-box area of the inliers as a fraction of each image. */
  spreadViral: number;
  spreadCandidate: number;
  /** Share of each image's photo region (bounding box of its photo blocks) that the inliers' bounding box covers. */
  photoSpreadViral: number;
  photoSpreadCandidate: number;
  /** Row-major 3x3 homography mapping viral to candidate, or null. */
  homography: number[] | null;
  /** Why the homography is not plausible, or null when it is. */
  geometryProblem: string | null;
  /** Pixel agreement over the aligned overlap (zeros when there is no homography). */
  photometric: Agreement;
  ms: number;
}

/** ORB keypoints and descriptors of one image, kept as plain arrays so they can be reused across pairs. */
export interface Features {
  /** x, y of each kept keypoint, interleaved. */
  points: Float32Array;
  /** 32 bytes per keypoint. */
  descriptors: Uint8Array;
  count: number;
}

const featureCache = new WeakMap<GrayImage, Promise<Features>>();

/** Features of `img`, computed once per image object. */
export function featuresOf(img: GrayImage): Promise<Features> {
  let f = featureCache.get(img);
  if (!f) {
    f = extractFeatures(img);
    featureCache.set(img, f);
  }
  return f;
}

async function extractFeatures(img: GrayImage): Promise<Features> {
  const cv = await loadOpenCv();
  const o = MATCH_CONFIG.orb;
  const owned: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(x: T): T => {
    owned.push(x);
    return x;
  };
  try {
    const mat = own(new cv.Mat(img.height, img.width, cv.CV_8UC1));
    mat.data.set(img.data);
    const orb = own(
      new cv.ORB(o.detectFeatures, o.scaleFactor, o.nLevels, o.edgeThreshold, 0, 2, cv.ORB_HARRIS_SCORE, o.patchSize, o.fastThreshold),
    );
    const detected = own(new cv.KeyPointVector());
    orb.detect(mat, detected, own(new cv.Mat()));
    const kept = own(new cv.KeyPointVector());
    for (const kp of bucketKeypoints(detected, img)) kept.push_back(kp);
    const descriptors = own(new cv.Mat());
    orb.compute(mat, kept, descriptors);
    // compute() may drop keypoints near the border; rows and kept stay aligned.
    const count = descriptors.rows;
    const points = new Float32Array(2 * count);
    for (let i = 0; i < count; i++) {
      const pt = kept.get(i).pt;
      points[2 * i] = pt.x;
      points[2 * i + 1] = pt.y;
    }
    return { points, descriptors: Uint8Array.from(descriptors.data.subarray(0, count * 32)), count };
  } finally {
    for (const x of owned.reverse()) x.delete();
  }
}

/**
 * ORB keypoints on both images, Lowe ratio test on Hamming kNN matches, then
 * a RANSAC homography from `viral` to `candidate`. OpenCV's RANSAC draws
 * from its own fixed-seed RNG; the global seed is set too so any other
 * random draw is pinned as well.
 */
export async function matchKeypoints(
  viral: GrayImage,
  candidate: GrayImage,
  seed: number = MATCH_CONFIG.ransac.seed,
): Promise<KeypointResult> {
  const [fa, fb] = await Promise.all([featuresOf(viral), featuresOf(candidate)]);
  return matchFeatures(viral, fa, candidate, fb, seed);
}

export async function matchFeatures(
  viral: GrayImage,
  fa: Features,
  candidate: GrayImage,
  fb: Features,
  seed: number = MATCH_CONFIG.ransac.seed,
): Promise<KeypointResult> {
  const cv = await loadOpenCv();
  const { orb: o, ransac: r } = MATCH_CONFIG;
  const start = performance.now();
  const owned: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(x: T): T => {
    owned.push(x);
    return x;
  };
  const descMat = (f: Features): CvMat => {
    const m = own(new cv.Mat(f.count, 32, cv.CV_8UC1));
    m.data.set(f.descriptors);
    return m;
  };

  try {
    cv.setRNGSeed(seed);
    const base = {
      keypointsViral: fa.count,
      keypointsCandidate: fb.count,
      goodMatches: 0,
      inliers: 0,
      inlierRatio: 0,
      spreadViral: 0,
      spreadCandidate: 0,
      photoSpreadViral: 0,
      photoSpreadCandidate: 0,
      homography: null,
      geometryProblem: "too few keypoints",
      photometric: { cellsCompared: 0, cellsAgreeing: 0, agreement: 0, cellsGraphic: 0, cellPx: 0 },
    };
    if (fa.count < 2 || fb.count < 2) return { ...base, ms: performance.now() - start };

    const matcher = own(new cv.BFMatcher(cv.NORM_HAMMING, false));
    const knn = own(new cv.DMatchVectorVector());
    matcher.knnMatch(descMat(fa), descMat(fb), knn, 2);

    const src: number[] = [];
    const dst: number[] = [];
    for (let i = 0; i < knn.size(); i++) {
      const pair = knn.get(i);
      if (pair.size() >= 2) {
        const best = pair.get(0);
        if (best.distance < o.ratioTest * pair.get(1).distance) {
          src.push(fa.points[2 * best.queryIdx]!, fa.points[2 * best.queryIdx + 1]!);
          dst.push(fb.points[2 * best.trainIdx]!, fb.points[2 * best.trainIdx + 1]!);
        }
      }
      pair.delete();
    }
    const goodMatches = src.length / 2;
    if (goodMatches < 4) {
      return { ...base, goodMatches, geometryProblem: "fewer than 4 matches", ms: performance.now() - start };
    }

    const srcMat = own(cv.matFromArray(goodMatches, 1, cv.CV_32FC2, src));
    const dstMat = own(cv.matFromArray(goodMatches, 1, cv.CV_32FC2, dst));
    const mask = own(new cv.Mat());
    const h = own(cv.findHomography(srcMat, dstMat, cv.RANSAC, r.reprojThresholdPx, mask, r.maxIters, r.confidence));
    if (h.rows !== 3 || h.cols !== 3) {
      return { ...base, goodMatches, geometryProblem: "no homography found", ms: performance.now() - start };
    }
    const homography = Array.from(h.data64F);

    const inA: number[] = [];
    const inB: number[] = [];
    for (let i = 0; i < goodMatches; i++) {
      if (mask.data[i]) {
        inA.push(src[2 * i]!, src[2 * i + 1]!);
        inB.push(dst[2 * i]!, dst[2 * i + 1]!);
      }
    }
    const inliers = inA.length / 2;
    const geometryProblem = homographyProblem(homography, viral);
    return {
      ...base,
      goodMatches,
      inliers,
      inlierRatio: inliers / goodMatches,
      spreadViral: bboxFraction(inA, viral),
      spreadCandidate: bboxFraction(inB, candidate),
      photoSpreadViral: photoSpread(inA, viral),
      photoSpreadCandidate: photoSpread(inB, candidate),
      homography,
      geometryProblem,
      photometric: geometryProblem ? base.photometric : photometricAgreement(viral, candidate, homography),
      ms: performance.now() - start,
    };
  } finally {
    for (const x of owned.reverse()) x.delete();
  }
}

/**
 * Keep at most `nFeatures` keypoints, spread over a bucketGrid x bucketGrid
 * grid: each cell keeps its strongest share first, then leftover budget goes
 * to the strongest remaining points. Without this, bold text in a screenshot
 * (the strongest corners on the page) takes the whole budget and the photo
 * gets none. Ties break on position so the selection is deterministic.
 */
function bucketKeypoints(detected: CvVector<CvKeyPoint>, img: GrayImage): CvKeyPoint[] {
  const { nFeatures, bucketGrid } = MATCH_CONFIG.orb;
  const all: CvKeyPoint[] = [];
  for (let i = 0; i < detected.size(); i++) all.push(detected.get(i));
  all.sort((a, b) => b.response - a.response || a.pt.y - b.pt.y || a.pt.x - b.pt.x || a.octave - b.octave);
  if (all.length <= nFeatures) return all;

  const perCell = Math.floor(nFeatures / (bucketGrid * bucketGrid));
  const used = new Uint16Array(bucketGrid * bucketGrid);
  const kept: CvKeyPoint[] = [];
  const rest: CvKeyPoint[] = [];
  for (const kp of all) {
    const cx = Math.min(bucketGrid - 1, Math.floor((kp.pt.x / img.width) * bucketGrid));
    const cy = Math.min(bucketGrid - 1, Math.floor((kp.pt.y / img.height) * bucketGrid));
    const cell = cy * bucketGrid + cx;
    if (used[cell]! < perCell) {
      used[cell]!++;
      kept.push(kp);
    } else rest.push(kp);
  }
  return kept.concat(rest.slice(0, nFeatures - kept.length));
}

function bbox(xy: number[]): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    x0 = Math.min(x0, xy[i]!);
    x1 = Math.max(x1, xy[i]!);
    y0 = Math.min(y0, xy[i + 1]!);
    y1 = Math.max(y1, xy[i + 1]!);
  }
  return [x0, y0, x1, y1];
}

function bboxFraction(xy: number[], img: GrayImage): number {
  if (xy.length < 4) return 0;
  const [x0, y0, x1, y1] = bbox(xy);
  return ((x1 - x0) * (y1 - y0)) / (img.width * img.height);
}

/**
 * How much of the image's photo region the inliers span. A crop pasted
 * into another photo is matched only over the crop, so its inliers span a
 * small part of both images' photo; a copy's inliers span most of at least one.
 */
function photoSpread(xy: number[], img: GrayImage): number {
  const region = photoBounds(img);
  if (xy.length < 4 || !region) return 0;
  const [x0, y0, x1, y1] = bbox(xy);
  const [px0, py0, px1, py1] = region;
  const w = Math.max(0, Math.min(x1, px1) - Math.max(x0, px0));
  const h = Math.max(0, Math.min(y1, py1) - Math.max(y0, py0));
  return (w * h) / ((px1 - px0) * (py1 - py0));
}

/**
 * A copy of an image maps onto it by a similarity-like transform: no mirror,
 * bounded scale, little shear, mild perspective and a convex outline.
 */
export function homographyProblem(h: number[], viral: GrayImage): string | null {
  const d = MATCH_CONFIG.decision;
  if (h.length !== 9 || h.some((v) => !Number.isFinite(v))) return "non-finite homography";
  const [a, b, , c, e, , g, k] = h as [number, number, number, number, number, number, number, number, number];
  const det = a * e - b * c;
  if (det <= 0) return "homography mirrors or collapses the image";
  const scale = Math.sqrt(det);
  if (scale < d.minScale || scale > d.maxScale) return `scale ${scale.toFixed(2)} out of bounds`;

  // Singular values of the 2x2 affine part.
  const s1 = a * a + b * b + c * c + e * e;
  const root = Math.sqrt(Math.max(0, s1 * s1 - 4 * det * det));
  const sMax = Math.sqrt((s1 + root) / 2);
  const sMin = Math.sqrt(Math.max(0, (s1 - root) / 2));
  if (sMin === 0 || sMax / sMin > d.maxAnisotropy) return "homography shears or stretches too much";

  const corners: [number, number][] = [
    [0, 0],
    [viral.width, 0],
    [viral.width, viral.height],
    [0, viral.height],
  ];
  const projected: [number, number][] = [];
  for (const [x, y] of corners) {
    const w = g * x + k * y + 1;
    if (w < d.minPerspectiveW || w > d.maxPerspectiveW) return "perspective too strong";
    projected.push([(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w]);
  }
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = projected[i]!;
    const [x1, y1] = projected[(i + 1) % 4]!;
    const [x2, y2] = projected[(i + 2) % 4]!;
    const cross = Math.sign((x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1));
    if (cross === 0 || (sign !== 0 && cross !== sign)) return "projected outline is not convex";
    sign = cross;
  }
  return null;
}
