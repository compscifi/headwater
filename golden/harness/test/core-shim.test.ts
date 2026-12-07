import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adaptMatcher, createGoldenTrace, loadMatcher, type MatcherEvidence, toCoreEvidence, toCoreInput } from "../src/core-shim.js";
import { loadGoldenSet } from "../src/load.js";

const evidence = (e: Partial<MatcherEvidence>): MatcherEvidence => ({
  method: "orb_ransac",
  phash_distance: 12,
  dhash_distance: 14,
  inliers: 80,
  inlier_ratio: 0.6,
  verified: true,
  reason: "keypoint match",
  ...e,
});

describe("toCoreInput", () => {
  it("maps post links by host and passes nothing but the link, image URL or text", () => {
    expect(toCoreInput({ kind: "post_url", url: "https://x.com/a/status/1" })).toEqual({ kind: "x_url", url: "https://x.com/a/status/1" });
    expect(toCoreInput({ kind: "post_url", url: "https://twitter.com/a/status/1" }).kind).toBe("x_url");
    expect(toCoreInput({ kind: "post_url", url: "https://www.reddit.com/r/a/comments/b/c/" }).kind).toBe("reddit_url");
    expect(toCoreInput({ kind: "image_url", url: "https://upload.wikimedia.org/a.jpg" })).toEqual({ kind: "image_url", url: "https://upload.wikimedia.org/a.jpg" });
    expect(toCoreInput({ kind: "text", text: "hello" })).toEqual({ kind: "text", text: "hello" });
    expect(() => toCoreInput({ kind: "post_url", url: "https://www.facebook.com/x" })).toThrow(/no core input kind/);
  });

  it("maps every golden case without leaking a date, caption or hint", () => {
    for (const c of loadGoldenSet().cases) {
      const keys = Object.keys(toCoreInput(c.trace_input)).sort();
      expect(keys, c.id).toEqual(c.trace_input.kind === "text" ? ["kind", "text"] : ["kind", "url"]);
    }
  });
});

describe("matcher adapter", () => {
  it("maps matcher methods to core's", () => {
    expect(toCoreEvidence(evidence({ method: "perceptual_hash" })).method).toBe("phash");
    expect(toCoreEvidence(evidence({})).method).toBe("keypoint_ransac");
    const rejected = toCoreEvidence(evidence({ method: "none", verified: false, reason: "not the same image" }));
    expect(rejected).toMatchObject({ method: "keypoint_ransac", verified: false, detail: "not the same image" });
  });

  it("refuses evidence it cannot represent honestly", () => {
    expect(() => toCoreEvidence(evidence({ method: "guess" }))).toThrow(/unknown method/);
    expect(() => toCoreEvidence(evidence({ method: "none", verified: true }))).toThrow(/verified=true/);
  });

  it("hands the matcher bytes when core has them, otherwise the URL", async () => {
    const seen: unknown[] = [];
    const verify = adaptMatcher(async (a, b) => {
      seen.push(a, b);
      return evidence({});
    });
    const bytes = new Uint8Array([1, 2, 3]);
    await verify({ url: "https://a/1.jpg", bytes }, { url: "https://b/2.jpg" });
    expect(seen).toEqual([bytes, "https://b/2.jpg"]);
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
