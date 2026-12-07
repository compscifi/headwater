import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createAdapters, DEFAULT_LIMITS, fixtureVerifyMatch, type ImageRef, MemoryRawStore } from "@headwater/core";
import { describe, expect, it } from "vitest";
import { createGoldenTrace, goldenTraceFn, loadMatcher, toCoreInput } from "../src/core-shim.js";
import { loadGoldenSet } from "../src/load.js";
import { Receipt } from "../src/receipt.js";
import { countCopies, scoreCase } from "../src/score.js";
import { FIXTURE_VIRAL_URL, makeCase } from "./helpers.js";

describe("toCoreInput", () => {
  it("maps post links by host and passes nothing but the link, image URL or text", () => {
    expect(toCoreInput({ kind: "post_url", url: "https://x.com/a/status/1" })).toEqual({ kind: "x_url", url: "https://x.com/a/status/1" });
    expect(toCoreInput({ kind: "post_url", url: "https://twitter.com/a/status/1" }).kind).toBe("x_url");
    expect(toCoreInput({ kind: "post_url", url: "https://www.reddit.com/r/a/comments/b/c/" }).kind).toBe("reddit_url");
    expect(toCoreInput({ kind: "image_url", url: "https://upload.wikimedia.org/a.jpg" })).toEqual({ kind: "image_url", url: "https://upload.wikimedia.org/a.jpg" });
    expect(toCoreInput({ kind: "text", text: "hello" })).toEqual({ kind: "text", text: "hello" });
    expect(() => toCoreInput({ kind: "post_url", url: "https://www.facebook.com/x" })).toThrow(/no core input kind/);
  });

  it("maps every golden case without leaking a caption, hint or expected date", () => {
    for (const c of loadGoldenSet().cases) {
      const core = toCoreInput(c.trace_input);
      const keys = Object.keys(core).sort();
      if (c.category === "negative_proxy") {
        expect(keys, c.id).toEqual(["kind", "posted_at", "url"]);
        expect(core, c.id).toMatchObject({ posted_at: c.scoring.input_date });
      } else {
        expect(keys, c.id).toEqual(c.trace_input.kind === "text" ? ["kind", "text"] : ["kind", "url"]);
      }
    }
  });

  it("passes a negative proxy's upload time to core as the input's posted_at", () => {
    const input = { kind: "image_url" as const, url: "https://upload.wikimedia.org/a.jpg", posted_at: "2026-12-06T23:46:15Z" };
    expect(toCoreInput(input)).toEqual(input);
  });
});

/** Writes a stand-in matcher module for tests only; a golden run loads matcher/src/index.ts. */
function writeMatcher(dir: string, body: string): string {
  const path = join(dir, `matcher-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(path, body);
  return path;
}

const REJECT = `export const calls = [];
export async function verifyMatch(viral, candidate, opts) {
  calls.push({ viral, candidate, opts });
  return { method: "none", phash_distance: 31, dhash_distance: 29, inliers: 4, inlier_ratio: 0.05, verified: false, reason: "not the same image" };
}`;

/** Stands in for core's guarded download in fixture runs, so the matcher gets bytes as it does live. */
const fetchBytes = async (url: string): Promise<ImageRef> => ({ url, bytes: new TextEncoder().encode(url) });

const UNREADABLE = `export async function verifyMatch() {
  throw Object.assign(new Error("candidate returned HTTP 404"), { name: "ImageInputError" });
}`;

describe("loadMatcher", () => {
  const dir = mkdtempSync(join(tmpdir(), "golden-matcher-"));

  it("wraps the matcher with core's matcherVerifyMatch: bytes only, never a URL, 12 s limit", async () => {
    const entry = writeMatcher(dir, REJECT);
    const verify = await loadMatcher(entry);
    const viral = new Uint8Array([1, 2, 3]);
    const candidate = new Uint8Array([4, 5, 6]);
    const signal = new AbortController().signal;
    await verify({ url: "https://a/1.jpg", bytes: viral }, { url: "https://b/2.jpg", bytes: candidate }, signal);
    await expect(verify({ url: "https://a/1.jpg", bytes: viral }, { url: "https://b/2.jpg" }, signal)).rejects.toThrow(
      /bytes only, and the candidate image was not downloaded/,
    );
    const { calls } = (await import(pathToFileURL(entry).href)) as { calls: unknown[] };
    expect(calls).toEqual([{ viral, candidate, opts: { timeoutMs: DEFAULT_LIMITS.verifyTimeoutMs } }]);
  });

  it("refuses a module without verifyMatch", async () => {
    await expect(loadMatcher(writeMatcher(dir, "export const x = 1;"))).rejects.toThrow(/does not export verifyMatch/);
  });

  it("lets a matcher rejection reach the receipt as method none, never as a keypoint match", async () => {
    const trace = goldenTraceFn({
      adapters: createAdapters({ mode: "fixture", scenario: "recycled-photo" }),
      verifyMatch: await loadMatcher(writeMatcher(dir, REJECT)),
      rawStore: new MemoryRawStore(),
      fetchImage: fetchBytes,
    });
    const receipt = Receipt.parse(await trace({ kind: "post_url", url: FIXTURE_VIRAL_URL }, { signal: new AbortController().signal }));
    expect(receipt.copies.length).toBeGreaterThan(0);
    for (const copy of receipt.copies) expect(copy.match).toMatchObject({ method: "none", verified: false, reason: "not the same image" });
    expect(receipt.headwater.state).toBe("none_found");
    expect(countCopies(receipt)).toEqual({ compared: receipt.copies.length, not_compared: 0, verified: 0 });
  });

  it("records a candidate the matcher could not load as not compared, and leaves it unscored", async () => {
    const trace = goldenTraceFn({
      adapters: createAdapters({ mode: "fixture", scenario: "recycled-photo" }),
      verifyMatch: await loadMatcher(writeMatcher(dir, UNREADABLE)),
      rawStore: new MemoryRawStore(),
      fetchImage: fetchBytes,
    });
    const receipt = Receipt.parse(await trace({ kind: "post_url", url: FIXTURE_VIRAL_URL }, { signal: new AbortController().signal }));
    for (const copy of receipt.copies) {
      expect(copy.state).toBe("not_checked");
      expect(copy.match.method).toBe("not_compared");
    }
    expect(receipt.headwater.state).toBe("not_checked");
    expect(countCopies(receipt)).toEqual({ compared: 0, not_compared: receipt.copies.length, verified: 0 });
    const positive = scoreCase(makeCase({}), receipt, 7);
    expect(positive.outcome).toBe("miss");
    expect(positive.reason).toMatch(/were not compared, so an earlier copy may exist/);
    expect(scoreCase(makeCase({ kind: "nothing_earlier" }), receipt, 7).outcome).toBe("inconclusive");
  });
});

describe("goldenTraceFn", () => {
  it("gives core the upload time, so the receipt dates the input by it rather than by the run", async () => {
    const controller = new AbortController();
    const trace = goldenTraceFn({
      adapters: createAdapters({ mode: "fixture", scenario: "recycled-photo" }),
      verifyMatch: fixtureVerifyMatch("recycled-photo"),
      rawStore: new MemoryRawStore(),
      fetchImage: fetchBytes,
    });
    const input = { kind: "image_url" as const, url: "https://upload.wikimedia.org/a.jpg", posted_at: "2026-12-06T23:46:15Z" };
    const receipt = Receipt.parse(await trace(input, { signal: controller.signal }));
    expect(receipt.reference_time).toBe("2026-12-06T23:46:15.000Z");
    expect(receipt.viral_post.posted_at).toBe("2026-12-06T23:46:15.000Z");
  });

  it("passes the case signal to core, which stops and still returns a receipt", async () => {
    const controller = new AbortController();
    controller.abort(new Error("case timeout"));
    const trace = goldenTraceFn({
      adapters: createAdapters({ mode: "fixture", scenario: "recycled-photo" }),
      verifyMatch: fixtureVerifyMatch("recycled-photo"),
      rawStore: new MemoryRawStore(),
    });
    const receipt = Receipt.parse(await trace({ kind: "post_url", url: FIXTURE_VIRAL_URL }, { signal: controller.signal }));
    expect(receipt.calls).toHaveLength(0);
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.mode).toBe("local");
  });
});

describe("createGoldenTrace", () => {
  const rawDir = mkdtempSync(join(tmpdir(), "golden-raw-"));

  it("stops before any call when keys are missing", async () => {
    await expect(createGoldenTrace({ rawDir, env: {} })).rejects.toThrow(/DESEARCH_API_KEY, MACROCOSMOS_API_KEY, CHUTES_API_KEY/);
  });

  it("stops before any call when the matcher is missing, instead of using a stand-in", async () => {
    const env = { DESEARCH_API_KEY: "k", MACROCOSMOS_API_KEY: "k", CHUTES_API_KEY: "k" };
    await expect(createGoldenTrace({ rawDir, env, matcherEntry: join(rawDir, "no-matcher.ts") })).rejects.toThrow(
      /image matcher not found/,
    );
    await expect(loadMatcher(join(rawDir, "no-matcher.ts"))).rejects.toThrow(/never uses a stand-in matcher/);
  });
});
