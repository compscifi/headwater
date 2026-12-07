import { createRequire } from "node:module";

/**
 * The slice of the OpenCV.js (WASM) API the matcher uses. Declared here
 * instead of importing the package's generated typings so the boundary
 * is explicit and small.
 */
export interface CvMat {
  rows: number;
  cols: number;
  data: Uint8Array;
  data64F: Float64Array;
  delete(): void;
}
export interface CvPoint {
  x: number;
  y: number;
}
export interface CvKeyPoint {
  pt: CvPoint;
  response: number;
  octave: number;
}
export interface CvVector<T> {
  size(): number;
  get(i: number): T;
  push_back(item: T): void;
  delete(): void;
}
export interface CvDMatch {
  queryIdx: number;
  trainIdx: number;
  distance: number;
}
export interface CvOrb {
  detect(img: CvMat, keypoints: CvVector<CvKeyPoint>, mask: CvMat): void;
  compute(img: CvMat, keypoints: CvVector<CvKeyPoint>, descriptors: CvMat): void;
  delete(): void;
}
export interface CvMatcher {
  knnMatch(query: CvMat, train: CvMat, matches: CvVector<CvVector<CvDMatch>>, k: number): void;
  delete(): void;
}
export interface Cv {
  Mat: new (rows?: number, cols?: number, type?: number) => CvMat;
  KeyPointVector: new () => CvVector<CvKeyPoint>;
  DMatchVectorVector: new () => CvVector<CvVector<CvDMatch>>;
  ORB: new (
    nfeatures: number,
    scaleFactor: number,
    nlevels: number,
    edgeThreshold: number,
    firstLevel: number,
    WTA_K: number,
    scoreType: number,
    patchSize: number,
    fastThreshold: number,
  ) => CvOrb;
  BFMatcher: new (normType: number, crossCheck: boolean) => CvMatcher;
  matFromArray(rows: number, cols: number, type: number, values: ArrayLike<number>): CvMat;
  findHomography(
    src: CvMat,
    dst: CvMat,
    method: number,
    reprojThreshold: number,
    mask: CvMat,
    maxIters: number,
    confidence: number,
  ): CvMat;
  setRNGSeed(seed: number): void;
  CV_8UC1: number;
  CV_32FC2: number;
  NORM_HAMMING: number;
  RANSAC: number;
  ORB_HARRIS_SCORE: number;
}

let loading: Promise<Cv> | undefined;
let loadMs: number | undefined;

/**
 * Loads the single-file OpenCV.js build once per process. The package's
 * CommonJS export is a Promise that resolves to the initialised module.
 */
export function loadOpenCv(): Promise<Cv> {
  loading ??= (async () => {
    const start = performance.now();
    const require = createRequire(import.meta.url);
    const exported: unknown = require("@techstark/opencv-js");
    const cv = (await exported) as Cv;
    if (typeof cv.findHomography !== "function") {
      throw new Error("OpenCV.js loaded without findHomography");
    }
    loadMs = performance.now() - start;
    return cv;
  })();
  return loading;
}

/** Milliseconds the first loadOpenCv() call took, once it has finished. */
export function openCvLoadMs(): number | undefined {
  return loadMs;
}
