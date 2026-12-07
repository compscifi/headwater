import { describe, expect, it, vi } from "vitest";

import { poolSize, poolVerifyMatch, MAX_POOL_SIZE } from "./matcher";

describe("poolSize", () => {
  it("defaults to 2 and never exceeds the cap", () => {
    expect(poolSize({})).toBe(2);
    expect(poolSize({ HW_POOL: "1" })).toBe(1);
    expect(poolSize({ HW_POOL: "12" })).toBe(MAX_POOL_SIZE);
    expect(poolSize({ HW_POOL: "zero" })).toBe(2);
  });
});

describe("poolVerifyMatch", () => {
  it("hands the pool bytes only, and refuses a URL-only image without touching the pool", async () => {
    const verifyMatch = vi.fn(async () => ({ method: "none", phash_distance: 30, dhash_distance: 30, inliers: 0, inlier_ratio: 0, verified: false, reason: "different" }));
    const pool = { verifyMatch, close: async () => undefined };
    const verify = poolVerifyMatch(async () => pool);
    const bytes = new Uint8Array([1, 2, 3]);
    const signal = new AbortController().signal;
    await verify({ bytes }, { bytes }, signal);
    expect(verifyMatch).toHaveBeenCalledWith(bytes, bytes, { signal });
    await expect(verify({ bytes }, { url: "https://example.com/a.jpg" }, signal)).rejects.toMatchObject({ name: "ImageInputError" });
    expect(verifyMatch).toHaveBeenCalledTimes(1);
  });
});
