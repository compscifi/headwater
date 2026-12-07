import { beforeAll, describe, expect, it } from "vitest";
import { compositePairs, makeComposites } from "../scripts/composites.ts";
import { runPairs, type PairResult, type ReportedPair } from "../scripts/pairs.ts";

let results: PairResult<ReportedPair>[];

beforeAll(async () => {
  await makeComposites();
  results = await runPairs(compositePairs().filter((p) => p.expected !== null));
});

describe("composites, stickers and meme text", () => {
  it("rejects a composite against the source of its pasted crop", () => {
    const negatives = results.filter((r) => r.expected === false);
    expect(negatives.length).toBeGreaterThanOrEqual(20);
    expect(negatives.filter((r) => r.details.verified).map((r) => `${r.viral} vs ${r.candidate}: ${r.details.reason}`)).toEqual([]);
  });

  it("says why when only the pasted crop matches", () => {
    const spread = results.filter((r) => r.expected === false && /the matching area covers too little of the photo/.test(r.details.reason));
    expect(spread.length).toBeGreaterThan(0);
    for (const r of spread) {
      expect(r.details.reason).toMatch(/of the two photos, need 45% of one\./);
      expect(r.details.reason).toMatch(/when a crop is pasted into another photo, or when the photo's detail fills only part of its frame$/);
    }
  });

  it("verifies stickers, meme text and a whole photo inset into another", () => {
    const missed = results.filter((r) => r.expected === true && !r.details.verified).map((r) => `${r.viral} vs ${r.candidate}: ${r.details.reason}`);
    expect(missed).toEqual([]);
  });
});
