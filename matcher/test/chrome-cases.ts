import { beforeAll, expect, it } from "vitest";
import { chromePairs, makeChrome, type ChromeConfig } from "../scripts/chrome.ts";
import { runPairs, type PairResult } from "../scripts/pairs.ts";

/**
 * One layout of the identical-chrome corpus: every pair of different photos
 * in the same app chrome must be rejected, and every screenshot must match
 * its original. Each layout is its own test file so vitest runs them in parallel.
 */
export function chromeCases(layout: ChromeConfig["layout"]): void {
  let results: PairResult[];
  beforeAll(async () => {
    await makeChrome(layout);
    results = await runPairs(chromePairs(layout));
  });

  it("rejects every pair of different photos in identical chrome", () => {
    const negatives = results.filter((r) => !r.expected);
    expect(negatives.length).toBeGreaterThanOrEqual(144);
    const wrong = negatives.filter((r) => r.details.verified).map((r) => `${r.viral} vs ${r.candidate}: ${r.details.reason}`);
    expect(wrong).toEqual([]);
  });

  it("verifies every screenshot against its original", () => {
    const missed = results.filter((r) => r.expected && !r.details.verified).map((r) => `${r.viral} vs ${r.candidate}: ${r.details.reason}`);
    expect(missed).toEqual([]);
  });
}
