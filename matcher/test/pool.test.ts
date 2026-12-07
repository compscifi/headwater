import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMatcherPool, ImageInputError, MatchTimeoutError, verifyMatchDetailed, type MatchDetails } from "../src/index.ts";
import { TEST_HOOKS } from "../src/internal.ts";

const root = new URL("../test-images/originals/", import.meta.url).pathname;
const pool = createMatcherPool({ size: 2, deadlineMs: 20_000, [TEST_HOOKS]: true });
const hooks = pool[TEST_HOOKS]!;
let lighthouse: Buffer;
let market: Buffer;

beforeAll(async () => {
  [lighthouse, market] = await Promise.all([readFile(`${root}lighthouse.jpg`), readFile(`${root}market-a.jpg`)]);
});

afterAll(() => pool.close());

/** Evidence without wall-clock timings. */
function stable(d: MatchDetails): unknown {
  const { timings_ms: _t, keypoints: { ms: _a, ...kp }, keypoints_reverse: { ms: _b, ...kpr }, ...rest } = d;
  return { ...rest, kp, kpr };
}

describe("matcher pool", () => {
  it("gives the same evidence as the in-process call", async () => {
    const [pooled, direct] = await Promise.all([pool.verifyMatchDetailed(lighthouse, market), verifyMatchDetailed(lighthouse, market)]);
    expect(stable(pooled)).toEqual(stable(direct));
    const evidence = await pool.verifyMatch(lighthouse, lighthouse);
    expect(evidence).toMatchObject({ verified: true, method: "perceptual_hash" });
    expect(Object.keys(evidence).sort()).toEqual(["dhash_distance", "inlier_ratio", "inliers", "method", "phash_distance", "reason", "verified"]);
  });

  it("leaves the caller's buffers intact", async () => {
    const copy = Buffer.from(lighthouse);
    await pool.verifyMatch(lighthouse, market);
    expect(lighthouse.equals(copy)).toBe(true);
  });

  it("reports undecodable bytes as an input error", async () => {
    await expect(pool.verifyMatch(Buffer.from("<html>not an image</html>"), lighthouse)).rejects.toThrow(ImageInputError);
  });

  it("terminates a worker stuck in a busy loop at the deadline, and recovers", async () => {
    const before = hooks.threadIds();
    const deadlineMs = 500;
    const start = performance.now();
    const err = await hooks.spin({ deadlineMs }).catch((e: unknown) => e);
    const rejectedAfter = performance.now() - start;
    expect(err).toBeInstanceOf(MatchTimeoutError);
    expect(err).toBeInstanceOf(ImageInputError);
    expect(rejectedAfter).toBeLessThan(deadlineMs + 100);
    // The stuck thread is gone, not just abandoned: it exited within the deadline plus 100 ms.
    await expect.poll(() => hooks.exits.length, { timeout: 2_000 }).toBeGreaterThanOrEqual(1);
    const exit = hooks.exits.at(-1)!;
    expect(before).toContain(exit.threadId);
    expect(exit.at - start).toBeLessThan(deadlineMs + 100);
    expect(hooks.threadIds()).not.toContain(exit.threadId);
    // The replacement worker serves the next comparisons, on both slots.
    const results = await Promise.all([pool.verifyMatch(lighthouse, lighthouse), pool.verifyMatch(market, market)]);
    expect(results.every((r) => r.verified)).toBe(true);
  });

  it("keeps serving queued comparisons while one worker is stuck", async () => {
    const stuck = hooks.spin({ deadlineMs: 1_500 }).catch((e: unknown) => e);
    const results = await Promise.all([1, 2, 3].map(() => pool.verifyMatch(market, lighthouse)));
    expect(results.every((r) => !r.verified)).toBe(true);
    expect(await stuck).toBeInstanceOf(MatchTimeoutError);
  });

  it("terminates the worker when the caller aborts", async () => {
    const controller = new AbortController();
    const start = performance.now();
    const pending = hooks.spin({ deadlineMs: 60_000, signal: controller.signal }).catch((e: unknown) => e);
    setTimeout(() => controller.abort(), 200);
    expect(await pending).toBeInstanceOf(MatchTimeoutError);
    expect(performance.now() - start).toBeLessThan(300);
    expect((await pool.verifyMatch(lighthouse, lighthouse)).verified).toBe(true);
  });

  it("refuses work after close", async () => {
    const closing = createMatcherPool({ size: 1 });
    await closing.close();
    await expect(closing.verifyMatch(lighthouse, lighthouse)).rejects.toThrow(/closed/);
  });

  it("has no busy loop without the test hook", () => {
    const plain = createMatcherPool({ size: 1 });
    expect(plain[TEST_HOOKS]).toBeUndefined();
    return plain.close();
  });
});
