import { describe, expect, it } from "vitest";
import { DataUniverseAdapter } from "../src/adapters/dataUniverse.ts";
import { DesearchAdapter } from "../src/adapters/desearch.ts";
import { buildWindows } from "../src/dates.ts";
import type { SocialPost } from "../src/posts.ts";
import { broadTerms, xQueries } from "../src/queries.ts";
import { MemoryRawStore } from "../src/rawStore.ts";
import { mergeCandidates } from "../src/steps/search.ts";
import { selectCandidates } from "../src/steps/verify.ts";
import { createAdapters } from "../src/setup.ts";
import { traceReceipt, type TraceAdapters, type TraceInput, type TraceOptions, type VerifyMatch } from "../src/trace.ts";
import { FIXED_NOW, json, scriptedFetch } from "./helpers.ts";

const NO_MATCH = { method: "none", phash_distance: 32, dhash_distance: 32, inliers: 5, inlier_ratio: 0.2, verified: false, reason: "different image" };
const MATCH = { method: "perceptual_hash", phash_distance: 0, dhash_distance: 1, inliers: 200, inlier_ratio: 0.9, verified: true, reason: "near duplicate" };

const POSTED = "2026-12-01T00:00:00Z";
const upload: TraceInput = {
  kind: "image_upload",
  bytes: new TextEncoder().encode("pretend jpeg bytes for the viral image"),
  mime: "image/jpeg",
  caption: "Fog over the reservoir",
  posted_at: POSTED,
};

const tweet = (id: string, media: string[]) => ({
  id,
  text: "reservoir at dawn",
  created_at: "2026-11-30T12:00:00+00:00",
  url: `https://x.com/example_${id}/status/${id}`,
  user: { id: `u${id}`, username: `example_${id}`, followers_count: 10 },
  media: media.map((media_url) => ({ media_url, type: "photo" })),
});

/** A live Desearch: `search` answers every X search, `byUrl` answers GET /twitter/urls. */
function liveDesearch(search: unknown[], byUrl: unknown[] = []) {
  const fake = scriptedFetch([
    (url) => {
      const { pathname } = new URL(url);
      if (pathname === "/twitter") return json(200, search);
      return json(200, pathname === "/twitter/urls" ? byUrl : pathname === "/web" ? { data: [] } : { results: [] });
    },
  ]);
  const urlReads = () => fake.seen.map((s) => new URL(s.url)).filter((u) => u.pathname === "/twitter/urls");
  return { adapter: new DesearchAdapter({ mode: "live", apiKey: "dsk_test_key_123456", fetchImpl: fake.impl }), urlReads };
}

const chutes = () => createAdapters({ mode: "fixture", scenario: "fresh-photo" }).chutes;

function trace(adapters: Partial<TraceAdapters>, verifyMatch: VerifyMatch, extra: Partial<TraceOptions> = {}) {
  return traceReceipt(upload, {
    adapters: { desearch: null, dataUniverse: null, chutes: chutes(), itsAi: null, ...adapters },
    verifyMatch,
    rawStore: new MemoryRawStore(),
    now: () => FIXED_NOW,
    fetchImage: async (url) => ({ url, bytes: new TextEncoder().encode(url), mime: "image/jpeg" }),
    ...extra,
  });
}

/** Confirms one photo, by the URL it was downloaded from. */
const matches =
  (target: string): VerifyMatch =>
  async (_viral, candidate) =>
    candidate.url === target ? MATCH : NO_MATCH;

describe("queries built from the describe step's terms", () => {
  it("asks for a multi-word name alone, then the name with any of the other terms", () => {
    const sets = [["Kid Rock", "Pentagon"], ["Kid Rock", "Hormuz"], ["Pentagon briefing", "Kid Rock"]];
    expect(xQueries(sets)).toEqual(["Kid Rock Pentagon", "Kid Rock", 'Kid Rock (Pentagon OR Hormuz OR "Pentagon briefing")', "Kid Rock Hormuz", "Pentagon briefing Kid Rock"]);
    expect(broadTerms(sets)).toEqual(["Kid Rock"]);
  });

  it("keeps a one-word subject together with other terms, so one common word is never searched alone", () => {
    const sets = [["Trump", "Gandhi", "Jesus"], ["Trump", "Kennedy", "Gandhi"], ["trump", "White House"]];
    expect(xQueries(sets).slice(0, 3)).toEqual(["Trump Gandhi Jesus", "Trump (Gandhi OR Jesus OR Kennedy)", 'Trump "White House"']);
    expect(broadTerms(sets)).toEqual(["Trump", "Gandhi"]);
  });

  it("drops characters that would change the query's meaning, and copes with nothing to ask", () => {
    expect(xQueries([['the "drip"', "(pope)"]])).toContain("the drip");
    expect(xQueries([])).toEqual([]);
    expect(broadTerms([])).toEqual([]);
    expect(broadTerms([["fog"]])).toEqual(["fog"]);
  });
});

describe("photos a search left out", () => {
  const photo = "https://pbs.twimg.com/media/original.jpg";

  it("re-reads posts returned without media in one call, and can then confirm one", async () => {
    const { adapter, urlReads } = liveDesearch([tweet("11", []), tweet("12", ["https://pbs.twimg.com/media/other.jpg"])], [tweet("11", [photo])]);
    const receipt = await trace({ desearch: adapter }, matches(photo));
    expect(urlReads()).toHaveLength(1);
    expect(urlReads()[0]!.searchParams.getAll("urls")).toEqual(["https://x.com/example_11/status/11"]);
    expect(receipt.headwater).toMatchObject({ state: "result", author: "example_11" });
    const copy = receipt.copies.find((c) => c.author === "example_11")!;
    expect(copy.media_url).toBe(photo);
    // The search that found the post stays its source; the call that supplied the photo is linked beside it.
    const endpoint = (id: string | null) => receipt.calls.find((c) => c.call_id === id)?.endpoint;
    expect(endpoint(copy.call_id)).toBe("GET /twitter");
    expect(copy.related_call_ids.map(endpoint)).toContain("GET /twitter/urls");
  });

  it("sends no extra call when every post came with its photo", async () => {
    const { adapter, urlReads } = liveDesearch([tweet("12", [photo])]);
    await trace({ desearch: adapter }, matches("none"));
    expect(urlReads()).toEqual([]);
  });

  it("a duplicate that has the photo completes the first copy of the post, without changing the caller's object", () => {
    const post = (call_id: string, media: { url: string; type: string }[], rank: number): SocialPost => ({
      platform: "x", id: "1", url: "https://x.com/a/status/1", author: "a", author_followers: null, posted_at: POSTED, text: "t", media, subnet: "desearch", call_id, raw_response_url: "", rank,
    });
    const first = post("c1", [], 4);
    const { candidates } = mergeCandidates([first, post("c2", [{ url: photo, type: "photo" }], 1)], new Set());
    expect(candidates).toEqual([{ ...first, media: [{ url: photo, type: "photo" }], rank: 1 }]);
    expect(first.media).toEqual([]);
  });
});

describe("posts with several photos", () => {
  const photos = ["a", "b", "c", "d"].map((n) => `https://pbs.twimg.com/media/${n}.jpg`);

  it("confirms the post on whichever photo matches, and shows that photo", async () => {
    const { adapter } = liveDesearch([tweet("21", photos)]);
    const receipt = await trace({ desearch: adapter }, matches(photos[1]!));
    expect(receipt.headwater).toMatchObject({ state: "result", author: "example_21" });
    expect(receipt.copies[0]).toMatchObject({ media_url: photos[1], match: { verified: true } });
    expect(receipt.searched.candidates.compared).toBe(1);
  });

  it("does not rule the post out while one of its photos could not be compared", async () => {
    const { adapter } = liveDesearch([tweet("21", photos)]);
    const verifyMatch: VerifyMatch = async (_viral, candidate) => {
      if (candidate.url === photos[2]) throw Object.assign(new Error("HTTP 404"), { name: "ImageInputError" });
      return NO_MATCH;
    };
    const receipt = await trace({ desearch: adapter }, verifyMatch);
    expect(receipt.copies[0]).toMatchObject({ state: "not_checked", media_url: photos[2], match: { method: "not_compared", verified: false } });
    expect(receipt.headwater.state).toBe("not_checked");
  });
});

describe("choosing what to compare", () => {
  const reference = new Date("2026-12-01T00:00:00Z");
  const windows = buildWindows(reference);
  const at = (id: string, hoursBefore: number, rank: number): SocialPost => ({
    platform: "x", id, url: `https://x.com/a/status/${id}`, author: "a", author_followers: null,
    posted_at: new Date(reference.getTime() - hoursBefore * 3_600_000).toISOString(),
    text: "t", media: [{ url: `https://pbs.twimg.com/media/${id}.jpg`, type: "photo" }], subnet: "desearch", call_id: "c1", raw_response_url: "", rank,
  });

  it("gives the day before the post its share, however many older candidates there are", () => {
    const old = Array.from({ length: 50 }, (_, i) => at(`old${i}`, 24 * 300 - i, i));
    const recent = [at("low", 20, 9), at("top", 1, 0)];
    const picked = selectCandidates([...old, ...recent], { reference, hasImage: true, maxVerify: 3, windows });
    expect(picked.toCompare.map((p) => p.id)).toEqual(["top", "old0", "low"]);
    expect(picked.overLimit).toHaveLength(49);
  });

  it("compares everything, earliest first, when it fits the limit", () => {
    const picked = selectCandidates([at("later", 1, 0), at("earlier", 200, 5)], { reference, hasImage: true, maxVerify: 40, windows });
    expect(picked.toCompare.map((p) => p.id)).toEqual(["earlier", "later"]);
    expect(picked.overLimit).toEqual([]);
  });

  it("warns when a candidate past the limit is earlier than the copy it names", async () => {
    const search = [tweet("31", ["https://pbs.twimg.com/media/31.jpg"]), { ...tweet("32", ["https://pbs.twimg.com/media/32.jpg"]), created_at: "2026-11-30T10:00:00+00:00" }];
    const { adapter } = liveDesearch(search);
    const receipt = await trace({ desearch: adapter }, matches("https://pbs.twimg.com/media/31.jpg"), { limits: { maxVerify: 1 } });
    expect(receipt.headwater.author).toBe("example_31");
    expect(receipt.notes).toContain("This is the earliest confirmed copy found, but 1 earlier candidate was not compared, so an earlier copy may exist.");
  });
});

describe("Data Universe over wide spans", () => {
  const item = (id: string, datetime: string) => ({ uri: `https://x.com/a/status/${id}`, datetime, content: "reservoir trail", user: { username: "@a" }, tweet: { id } });
  const liveDu = (items: unknown[]) => {
    const fake = scriptedFetch([(_url, init) => json(200, { data: (JSON.parse(String(init.body)) as { source: string }).source === "X" ? items : [] })]);
    return { adapter: new DataUniverseAdapter({ mode: "live", apiKey: "mc_test_key_123456", fetchImpl: fake.impl }), bodies: () => fake.seen.map((s) => JSON.parse(String(s.init.body)) as Record<string, unknown>) };
  };

  it("covers the whole range in two calls per platform, with few words", async () => {
    const { adapter, bodies } = liveDu([]);
    await trace({ dataUniverse: adapter }, matches("none"));
    const x = bodies().filter((b) => b.source === "X");
    expect(x.map((b) => [b.keywords, b.start_date, b.end_date])).toEqual([
      [["reservoir", "trail"], "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z"],
      [["reservoir", "trail"], "2025-12-01T00:00:00Z", "2026-10-31T23:59:59Z"],
    ]);
    expect(bodies()).toHaveLength(4);
  });

  it("files posts under the window they fall in, and claims no window a full answer did not reach", async () => {
    const { adapter } = liveDu([item("1", "2026-11-30T20:00:00Z"), item("2", "2026-11-28T00:00:00Z")]);
    const receipt = await trace({ dataUniverse: adapter }, matches("none"), { limits: { duLimit: 2 } });
    const curve = receipt.amplifiers.mention_curve.map((b) => [b.start.slice(0, 10), b.x]);
    // Newest first, cut at two posts: the 30-day window was never reached. The older call's posts fall outside its span.
    expect(curve.slice(2, 5)).toEqual([["2026-11-01", null], ["2026-11-24", 1], ["2026-11-30", 1]]);
  });
});
