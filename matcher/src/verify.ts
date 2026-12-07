import { MATCH_CONFIG } from "./config.ts";
import { hammingDistance, hashToHex } from "./hash.ts";
import type { FetchOptions } from "./fetch.ts";
import { loadBytes, prepareImage, type ImageInput, type PreparedImage } from "./image.ts";
import { featuresOf, matchFeatures, type Features, type KeypointResult } from "./keypoints.ts";
import { fineAgreement, type FineAgreement } from "./photometric.ts";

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
  /** Keypoint evidence with the viral image as the source, then swapped. */
  keypoints: KeypointResult;
  keypoints_reverse: KeypointResult;
  /** Fine pixel check, run only on a hash hit (null otherwise), in each direction. */
  fine: FineAgreement | null;
  fine_reverse: FineAgreement | null;
  /** Fine pixel check for the low-texture keypoint route, when it was tried. */
  low_texture: FineAgreement | null;
  low_texture_reverse: FineAgreement | null;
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
  return toEvidence(await verifyMatchDetailed(viral, candidate, opts));
}

/** The MatchEvidence fields of a detailed result. */
export function toEvidence(d: MatchDetails): MatchEvidence {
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

/**
 * What a verified row means; the receipt shows it with the evidence. An
 * edited copy (a pasted element, a changed line of text, a composite over
 * this background) still verifies, and so can a frame from the same fixed
 * camera, so the sentence says so.
 */
export const VERIFIED_MEANING =
  "the same image, possibly edited, cropped or re-encoded, or a frame shot moments apart from the same spot";

interface Direction {
  kp: KeypointResult;
  fine: FineAgreement | null;
  lowTexture: FineAgreement | null;
  decision: Pick<MatchEvidence, "method" | "verified" | "reason">;
}

async function judge(a: PreparedImage, fa: Features, b: PreparedImage, fb: Features, phash: number, dhash: number): Promise<Direction> {
  const kp = await matchFeatures(a.working, fa, b.working, fb);
  const { hash: h } = MATCH_CONFIG;
  const fine = phash <= h.nearDuplicatePhash && dhash <= h.nearDuplicateDhash ? bestFineAlignment(a, b, kp) : null;
  const lowTexture =
    kp.homography && lowTextureEligible(kp) && keypointFailures(kp).length > 0 ? fineAgreement(a.working, b.working, kp.homography) : null;
  return { kp, fine, lowTexture, decision: decide(phash, dhash, kp, fine, lowTexture) };
}

/**
 * Near duplicates share their framing, so the pixel check tries both the
 * corner-to-corner scaling and the RANSAC homography (when it is sane) and
 * keeps whichever agrees better.
 */
function bestFineAlignment(a: PreparedImage, b: PreparedImage, kp: KeypointResult): FineAgreement {
  const scaling = [b.working.width / a.working.width, 0, 0, 0, b.working.height / a.working.height, 0, 0, 0, 1];
  const options = [fineAgreement(a.working, b.working, scaling)];
  if (kp.homography && !kp.geometryProblem) options.push(fineAgreement(a.working, b.working, kp.homography));
  return options.reduce((best, f) =>
    f.largestCluster < best.largestCluster || (f.largestCluster === best.largestCluster && f.cellsDisagreeing < best.cellsDisagreeing) ? f : best,
  );
}

async function compareDetailed(a: PreparedImage, b: PreparedImage, decodeMs: number, t0: number): Promise<MatchDetails> {
  const [fa, fb] = await Promise.all([featuresOf(a.working), featuresOf(b.working)]);
  const phash = hammingDistance(a.phash, b.phash);
  const dhash = hammingDistance(a.dhash, b.dhash);
  const forward = await judge(a, fa, b, fb, phash, dhash);
  const reverse = await judge(b, fb, a, fa, phash, dhash);
  const { method, verified, reason } = combine(forward, reverse, phash, dhash);
  // Ties break on the ratio so the reported numbers do not depend on argument order.
  const fk = forward.kp;
  const rk = reverse.kp;
  const weaker = fk.inliers < rk.inliers || (fk.inliers === rk.inliers && fk.inlierRatio <= rk.inlierRatio) ? fk : rk;
  return {
    method,
    phash_distance: phash,
    dhash_distance: dhash,
    inliers: weaker.inliers,
    inlier_ratio: round(weaker.inlierRatio, 4),
    verified,
    reason,
    config_version: MATCH_CONFIG.version,
    phash_viral: hashToHex(a.phash),
    phash_candidate: hashToHex(b.phash),
    dhash_viral: hashToHex(a.dhash),
    dhash_candidate: hashToHex(b.dhash),
    keypoints: forward.kp,
    keypoints_reverse: reverse.kp,
    fine: forward.fine,
    fine_reverse: reverse.fine,
    low_texture: forward.lowTexture,
    low_texture_reverse: reverse.lowTexture,
    timings_ms: {
      decode: round(decodeMs, 1),
      keypoints: round(forward.kp.ms + reverse.kp.ms, 1),
      total: round(performance.now() - t0, 1),
    },
  };
}

/**
 * Symmetric by construction: the pair is judged with each image as the
 * viral one, and it is verified only when both directions pass. When both
 * pass on the keypoint rule, the matched region must also span most of at
 * least one image's photo: a crop of one photo pasted into another agrees
 * wherever the two overlap, but the overlap is a minority of both.
 */
function combine(forward: Direction, reverse: Direction, phash: number, dhash: number): Pick<MatchEvidence, "method" | "verified" | "reason"> {
  const f = forward.decision;
  const r = reverse.decision;
  if (f.verified && r.verified) {
    if (onKeypointRule(forward) && onKeypointRule(reverse)) {
      const spreadA = Math.max(forward.kp.photoSpreadViral, reverse.kp.photoSpreadCandidate);
      const spreadB = Math.max(forward.kp.photoSpreadCandidate, reverse.kp.photoSpreadViral);
      const min = MATCH_CONFIG.decision.minPhotoSpread;
      if (Math.max(spreadA, spreadB) < min) {
        return {
          method: "none",
          verified: false,
          reason:
            `not confirmed as a copy: pHash ${phash}/64, dHash ${dhash}/64; ${keypointSummary(forward.kp)}; ` +
            `the matching area covers too little of the photo: ${pct(spreadA)} and ${pct(spreadB)} of the two photos, need ${pct(min)} of one. ` +
            "This happens when a crop is pasted into another photo, or when the photo's detail fills only part of its frame",
        };
      }
    }
    const method = f.method === r.method ? f.method : "orb_ransac";
    const shown = f.method === method ? f : r;
    return { method, verified: true, reason: shown.reason };
  }
  if (!f.verified) return { method: "none", verified: false, reason: f.reason };
  return { method: "none", verified: false, reason: `${r.reason} (with the two images swapped)` };
}

/** Verified by the main keypoint rule, not by the near-duplicate or low-texture checks. */
function onKeypointRule(d: Direction): boolean {
  return d.decision.verified && d.decision.method === "orb_ransac" && keypointFailures(d.kp).length === 0;
}

const keypointSummary = (kp: KeypointResult) => `${kp.inliers} RANSAC inliers of ${kp.goodMatches} matches (${pct(kp.inlierRatio)})`;

export function decide(
  phash: number,
  dhash: number,
  kp: KeypointResult,
  fine: FineAgreement | null = null,
  lowTexture: FineAgreement | null = null,
): Pick<MatchEvidence, "method" | "verified" | "reason"> {
  const { hash: h, fine: fc } = MATCH_CONFIG;
  const hashHit = phash <= h.nearDuplicatePhash && dhash <= h.nearDuplicateDhash;
  const fineOk =
    fine !== null &&
    fine.cellsCompared > 0 &&
    fine.largestCluster <= fc.maxCluster &&
    fine.cellsDisagreeing <= fc.maxDisagreeingShare * fine.cellsCompared;
  if (hashHit && fineOk) {
    return {
      method: "perceptual_hash",
      verified: true,
      reason:
        `${VERIFIED_MEANING}: near duplicate, pHash ${phash}/64 and dHash ${dhash}/64, ` +
        `aligned pixels agree in ${fine.cellsCompared - fine.cellsDisagreeing}/${fine.cellsCompared} fine cells`,
    };
  }
  const summary = keypointSummary(kp);
  const failures = keypointFailures(kp);
  const ph = kp.photometric;
  if (failures.length === 0) {
    return {
      method: "orb_ransac",
      verified: true,
      reason: `${VERIFIED_MEANING}: keypoint match, ${summary}, consistent homography, aligned pixels agree in ${ph.cellsAgreeing}/${ph.cellsCompared} cells`,
    };
  }
  const lt = MATCH_CONFIG.lowTexture;
  if (
    lowTexture &&
    lowTextureEligible(kp) &&
    lowTexture.cellsCompared >= lt.minFineCells &&
    lowTexture.largestCluster <= lt.maxCluster &&
    lowTexture.cellsDisagreeing <= lt.maxDisagreeingShare * lowTexture.cellsCompared
  ) {
    return {
      method: "orb_ransac",
      verified: true,
      reason:
        `${VERIFIED_MEANING}: keypoint match on a low-texture image, ${summary}, consistent homography, ` +
        `aligned pixels agree in ${lowTexture.cellsCompared - lowTexture.cellsDisagreeing}/${lowTexture.cellsCompared} fine cells`,
    };
  }
  if (lowTexture) {
    failures.push(
      `low-texture check: aligned pixels differ in ${lowTexture.cellsDisagreeing}/${lowTexture.cellsCompared} fine cells ` +
        `(largest region ${lowTexture.largestCluster} cells)`,
    );
  }
  if (hashHit && fine) {
    failures.unshift(
      `hashes are close but aligned pixels differ in ${fine.cellsDisagreeing}/${fine.cellsCompared} fine cells ` +
        `(largest region ${fine.largestCluster} cells)`,
    );
  }
  return {
    method: "none",
    verified: false,
    reason: `not confirmed as a copy: pHash ${phash}/64, dHash ${dhash}/64; ${summary}; ${failures.join("; ")}`,
  };
}

function lowTextureEligible(kp: KeypointResult): boolean {
  const lt = MATCH_CONFIG.lowTexture;
  return (
    !kp.geometryProblem &&
    kp.inliers >= lt.minInliers &&
    kp.inlierRatio >= lt.minInlierRatio &&
    Math.min(kp.spreadViral, kp.spreadCandidate) >= lt.minInlierSpread
  );
}

function keypointFailures(kp: KeypointResult): string[] {
  const d = MATCH_CONFIG.decision;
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
  return failures;
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
