import { describe, expect, it } from "vitest";
import { decide, VERIFIED_MEANING, type FineAgreement, type KeypointResult } from "../src/index.ts";

const noKeypoints: KeypointResult = {
  keypointsViral: 0,
  keypointsCandidate: 0,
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
  ms: 0,
};
const fine = (cellsCompared: number, cellsDisagreeing: number, largestCluster: number): FineAgreement => ({
  cellsCompared,
  cellsDisagreeing,
  largestCluster,
  side: 320,
});

describe("decide: hashes are a prefilter", () => {
  it("does not verify on close hashes alone", () => {
    expect(decide(0, 0, noKeypoints, null).verified).toBe(false);
  });

  it("verifies a near duplicate whose aligned pixels agree", () => {
    const d = decide(2, 3, noKeypoints, fine(200, 1, 1));
    expect(d).toMatchObject({ verified: true, method: "perceptual_hash" });
    expect(d.reason.startsWith(`${VERIFIED_MEANING}: `)).toBe(true);
    expect(VERIFIED_MEANING).toMatch(/^the same image, possibly edited/);
  });

  it("rejects close hashes when one region of the aligned pixels differs", () => {
    const d = decide(4, 3, noKeypoints, fine(135, 8, 8));
    expect(d.verified).toBe(false);
    expect(d.reason).toMatch(/hashes are close but aligned pixels differ in 8\/135 fine cells \(largest region 8 cells\)/);
  });

  it("rejects close hashes when many scattered cells differ", () => {
    expect(decide(4, 3, noKeypoints, fine(100, 4, 1)).verified).toBe(false);
  });

  it("ignores the pixel check when the hashes are far apart", () => {
    expect(decide(30, 30, noKeypoints, fine(200, 0, 0)).verified).toBe(false);
  });
});
