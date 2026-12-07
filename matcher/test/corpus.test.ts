import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { matchKeypoints, prepareImage, verifyMatch, type MatchDetails } from "../src/index.ts";
import { makeTransforms } from "../scripts/make-transforms.ts";
import { buildPairs, runPairs, type PairResult } from "../scripts/pairs.ts";

let results: PairResult[];

beforeAll(async () => {
  await makeTransforms();
  results = await runPairs(buildPairs());
});

/** Evidence without wall-clock timings, for exact comparison. */
function stable(d: MatchDetails): unknown {
  const { timings_ms: _t, keypoints, keypoints_reverse, ...rest } = d;
  const { ms: _ms, ...kp } = keypoints;
  const { ms: _msr, ...kpr } = keypoints_reverse;
  return { ...rest, kp, kpr };
}

describe("corpus", () => {
  it("covers every category with both outcomes", () => {
    expect(results.filter((r) => r.expected).length).toBeGreaterThanOrEqual(140);
    expect(results.filter((r) => !r.expected).length).toBeGreaterThanOrEqual(140);
  });

  it("verifies every positive transform and real copy", () => {
    const missed = results.filter((r) => r.expected && !r.details.verified).map((r) => `${r.viral} vs ${r.candidate}: ${r.details.reason}`);
    expect(missed).toEqual([]);
  });

  it("rejects every negative, including shared captions and app chrome", () => {
    const wrong = results.filter((r) => !r.expected && r.details.verified).map((r) => `${r.viral} vs ${r.candidate}: ${r.details.reason}`);
    expect(wrong).toEqual([]);
  });
});

describe("determinism", () => {
  const sample = () =>
    results.filter((_, i) => i % 7 === 0).map((r) => ({ viral: `test-images/${r.viral}`, candidate: `test-images/${r.candidate}` }));

  it("gives identical evidence on a second run", async () => {
    const second = await runPairs(buildPairs());
    expect(second.map((r) => stable(r.details))).toEqual(results.map((r) => stable(r.details)));
  }, 600_000);

  it("does not depend on the RNG seed", async () => {
    const root = new URL("../", import.meta.url).pathname;
    for (const { viral, candidate } of sample().slice(0, 12)) {
      const [a, b] = await Promise.all([readFile(root + viral).then(prepareImage), readFile(root + candidate).then(prepareImage)]);
      const runs = await Promise.all([1, 0x5eed, 987654321].map((seed) => matchKeypoints(a.working, b.working, seed)));
      const strip = runs.map(({ ms: _ms, ...rest }) => rest);
      expect(strip[1]).toEqual(strip[0]);
      expect(strip[2]).toEqual(strip[0]);
    }
  }, 120_000);
});

describe("symmetry", () => {
  it("gives the same verdict, with the two directions swapped, when the arguments are swapped", async () => {
    const swapped = await runPairs(buildPairs().map((p) => ({ ...p, viral: p.candidate, candidate: p.viral })));
    const differ = swapped.filter((r, i) => r.details.verified !== results[i]!.details.verified).map((r) => `${r.viral} vs ${r.candidate}`);
    expect(differ).toEqual([]);
    swapped.forEach((r, i) => {
      const d = results[i]!.details;
      expect(r.details.method).toBe(d.method);
      expect(r.details.inliers).toBe(d.inliers);
      expect(r.details.inlier_ratio).toBe(d.inlier_ratio);
      const { ms: _a, ...forward } = d.keypoints;
      const { ms: _b, ...reverse } = r.details.keypoints_reverse;
      expect(reverse).toEqual(forward);
    });
  }, 600_000);
});

describe("verifyMatch", () => {
  it("returns exactly the MatchEvidence fields", async () => {
    const root = new URL("../test-images/", import.meta.url).pathname;
    const evidence = await verifyMatch(await readFile(`${root}generated/lighthouse--screenshot.png`), await readFile(`${root}originals/lighthouse.jpg`));
    expect(Object.keys(evidence).sort()).toEqual(["dhash_distance", "inlier_ratio", "inliers", "method", "phash_distance", "reason", "verified"]);
    expect(evidence).toMatchObject({ verified: true, method: "orb_ransac" });
  });
});
