import { MATCH_CONFIG } from "./config.ts";
import { hammingDistance, hashToHex } from "./hash.ts";
import type { FetchOptions } from "./fetch.ts";
import { loadBytes, prepareImage, type ImageInput, type PreparedImage } from "./image.ts";
import { matchKeypoints, type KeypointResult } from "./keypoints.ts";

/** The contract the Headwater pipeline consumes. */
export interface MatchEvidence {
  /** "perceptual_hash" or "orb_ransac" when verified, "none" when rejected. */
  method: string;
  phash_distance: number;
  dhash_distance: number;
  inliers: number;
  inlier_ratio: number;
  verified: boolean;
  reason: string;
}

export interface MatchDetails extends MatchEvidence {
  config_version: string;
  phash_viral: string;
  phash_candidate: string;
  dhash_viral: string;
  dhash_candidate: string;
  keypoints: KeypointResult;
  timings_ms: { decode: number; keypoints: number; total: number };
}

export type VerifyOptions = FetchOptions;

/**
 * Decide whether `candidate` is a copy of `viral`. Deterministic: the same
 * bytes always give the same evidence.
 */
export async function verifyMatch(
  viral: ImageInput,
  candidate: ImageInput,
  opts: VerifyOptions = {},
): Promise<MatchEvidence> {
  const d = await verifyMatchDetailed(viral, candidate, opts);
  return {
    method: d.method,
    phash_distance: d.phash_distance,
    dhash_distance: d.dhash_distance,
    inliers: d.inliers,
    inlier_ratio: d.inlier_ratio,
    verified: d.verified,
    reason: d.reason,
  };
}

export async function verifyMatchDetailed(
  viral: ImageInput,
  candidate: ImageInput,
  opts: VerifyOptions = {},
): Promise<MatchDetails> {
  const t0 = performance.now();
  const [a, b] = await Promise.all([loadBytes(viral, opts).then(prepareImage), loadBytes(candidate, opts).then(prepareImage)]);
  const t1 = performance.now();
  return compareDetailed(a, b, t1 - t0, t0);
}

/** Compare two already-prepared images; lets callers reuse the viral image across candidates. */
export async function comparePrepared(viral: PreparedImage, candidate: PreparedImage): Promise<MatchDetails> {
  return compareDetailed(viral, candidate, 0, performance.now());
}

async function compareDetailed(a: PreparedImage, b: PreparedImage, decodeMs: number, t0: number): Promise<MatchDetails> {
  const kp = await matchKeypoints(a.working, b.working);
  const phash = hammingDistance(a.phash, b.phash);
  const dhash = hammingDistance(a.dhash, b.dhash);
  const { method, verified, reason } = decide(phash, dhash, kp);
  return {
    method,
    phash_distance: phash,
    dhash_distance: dhash,
    inliers: kp.inliers,
    inlier_ratio: round(kp.inlierRatio, 4),
    verified,
    reason,
    config_version: MATCH_CONFIG.version,
    phash_viral: hashToHex(a.phash),
    phash_candidate: hashToHex(b.phash),
    dhash_viral: hashToHex(a.dhash),
    dhash_candidate: hashToHex(b.dhash),
    keypoints: kp,
    timings_ms: { decode: round(decodeMs, 1), keypoints: round(kp.ms, 1), total: round(performance.now() - t0, 1) },
  };
}

export function decide(
  phash: number,
  dhash: number,
  kp: KeypointResult,
): Pick<MatchEvidence, "method" | "verified" | "reason"> {
  const { hash: h, decision: d } = MATCH_CONFIG;
  if (phash <= h.nearDuplicatePhash && dhash <= h.nearDuplicateDhash) {
    return {
      method: "perceptual_hash",
      verified: true,
      reason: `near duplicate: pHash ${phash}/64 and dHash ${dhash}/64 within ${h.nearDuplicatePhash}/${h.nearDuplicateDhash}`,
    };
  }
  const summary = `${kp.inliers} RANSAC inliers of ${kp.goodMatches} matches (${pct(kp.inlierRatio)})`;
  const spread = Math.min(kp.spreadViral, kp.spreadCandidate);
  const failures: string[] = [];
  if (kp.inliers < d.minInliers) failures.push(`fewer than ${d.minInliers} inliers`);
  if (kp.inlierRatio < d.minInlierRatio) failures.push(`inlier ratio below ${pct(d.minInlierRatio)}`);
  if (kp.inliers > 0 && spread < d.minInlierSpread) {
    failures.push(`inliers cover ${pct(spread)} of the image, need ${pct(d.minInlierSpread)}`);
  }
  if (kp.geometryProblem && kp.inliers > 0) failures.push(kp.geometryProblem);
  const ph = kp.photometric;
  if (!kp.geometryProblem && kp.inliers > 0) {
    if (ph.cellsCompared < d.minCellsCompared) failures.push(`only ${ph.cellsCompared} textured cells overlap`);
    else if (ph.agreement < d.minAgreement) {
      failures.push(`aligned pixels agree in ${ph.cellsAgreeing}/${ph.cellsCompared} cells, need ${pct(d.minAgreement)}`);
    }
  }

  if (failures.length === 0) {
    return {
      method: "orb_ransac",
      verified: true,
      reason: `keypoint match: ${summary}, consistent homography, aligned pixels agree in ${ph.cellsAgreeing}/${ph.cellsCompared} cells`,
    };
  }
  return {
    method: "none",
    verified: false,
    reason: `not the same image: pHash ${phash}/64, dHash ${dhash}/64; ${summary}; ${failures.join("; ")}`,
  };
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
