import { describe, expect, it } from "vitest";

import type { Receipt } from "@headwater/core";

import {
  buildList,
  buildSearches,
  callLabels,
  datedPages,
  groupSearches,
  imageSrc,
  imageAlt,
  sampleBannerLead,
  sampleBannerStart,
  sampleBannerText,
  splitMark,
  splitSetAside,
  tracedImageSrc,
  unsentLines,
  formatGap,
  foldSummary,
  formatWhen,
  headline,
  negativeWords,
  shortEndpoint,
  matchLine,
  thenAndNow,
  timingLine,
  upstream,
  tracesPost,
  windowLines,
} from "./receipt-list";

describe("formatWhen", () => {
  it("prints UTC the same everywhere", () => {
    expect(formatWhen("2026-02-02T18:20:00.000Z")).toBe("2 Feb 2026, 18:20 UTC");
    expect(formatWhen(null)).toBeNull();
    expect(formatWhen("not a date")).toBeNull();
  });
});

describe("formatGap", () => {
  it("picks a plain unit", () => {
    expect(formatGap(30 * 60_000)).toBe("30 minutes");
    expect(formatGap(5 * 3_600_000)).toBe("5 hours");
    expect(formatGap(10 * 86_400_000)).toBe("10 days");
    expect(formatGap(25_127_100_000)).toBe("9 months"); // 290.8 days: rounded down, never up
    expect(formatGap(60 * 86_400_000)).toBe("60 days");
    expect(formatGap(61 * 86_400_000)).toBe("2 months");
    expect(formatGap(729 * 86_400_000)).toBe("23 months");
    expect(formatGap(3 * 365.25 * 86_400_000)).toBe("3 years");
    expect(formatGap(null)).toBeNull();
    expect(formatGap(-5)).toBeNull();
  });
});

describe("matchLine", () => {
  const base = { phash_distance: 4, dhash_distance: 5, inliers: 800, inlier_ratio: 0.81, verified: true, reason: "r" };
  it("says what confirmed a copy and what rejected one", () => {
    expect(matchLine({ ...base, method: "perceptual_hash" })).toMatchObject({ confirmed: true, text: expect.stringContaining("pHash 4/64") });
    expect(matchLine({ ...base, method: "orb_ransac" })).toMatchObject({ confirmed: true, text: expect.stringContaining("800 RANSAC inliers") });
    expect(matchLine({ ...base, method: "none", verified: false, inliers: 4 })).toMatchObject({ confirmed: false, text: expect.stringMatching(/^Not the same image/) });
    expect(matchLine({ ...base, method: "not_compared", verified: false, reason: "Not compared: timeout" })).toEqual({ confirmed: false, short: "Not compared: timeout", text: "Not compared: timeout" });
  });
});

describe("shortEndpoint", () => {
  it("keeps the method and the last segment of a long path, and leaves short paths and suffixes alone", () => {
    expect(shortEndpoint("POST /sn13.v1.Sn13Service/OnDemandData")).toBe("POST …/OnDemandData");
    expect(shortEndpoint("GET /twitter/user/posts · example_bigaccount")).toBe("GET /twitter/user/posts · example_bigaccount");
    expect(shortEndpoint("GET /twitter · “lightning eiffel tower”")).toBe("GET /twitter · “lightning eiffel tower”");
    expect(shortEndpoint("POST /sn13.v1.Sn13Service/OnDemandData · 7d")).toBe("POST …/OnDemandData · 7d");
    expect(shortEndpoint("local record")).toBe("local record");
  });
});

describe("foldSummary", () => {
  const match = { text: "long", short: "Same image: 765 RANSAC inliers", confirmed: true };
  it("keeps the figure and says when an image note is folded in too", () => {
    expect(foldSummary({ match, imageNote: null })).toBe("Same image: 765 RANSAC inliers");
    expect(foldSummary({ match, imageNote: "a grey frame we made" })).toBe("Same image: 765 RANSAC inliers · image note");
    expect(foldSummary({ match: null, imageNote: "a grey frame we made" })).toBe("Image note");
    expect(foldSummary({ match: null, imageNote: null })).toBeNull();
  });
  it("is derived from the matcher's own numbers", () => {
    const base = { phash_distance: 4, dhash_distance: 5, inliers: 765, inlier_ratio: 0.81, verified: true, reason: "r" };
    expect(matchLine({ ...base, method: "orb_ransac" }).short).toBe("Same image: 765 RANSAC inliers");
    expect(matchLine({ ...base, method: "perceptual_hash" }).short).toBe("Same image: pHash 4/64");
    expect(matchLine({ ...base, phash_distance: null, dhash_distance: null, method: "perceptual_hash" }).short).toBe("Same image: pixel check");
    expect(matchLine({ ...base, method: "none", verified: false }).short).toBe("Not the same image: 765 RANSAC inliers");
  });
});

describe("the receipt list", () => {
  const base = { phash_distance: 4, dhash_distance: 5, inliers: 800, inlier_ratio: 0.81, verified: true, reason: "r" };
  const copy = (id: string, match: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    platform: "x", subnet: "desearch", netuid: 22, call_id: `c_${id}`, raw_response_url: `/api/raw/r/c_${id}`, related_call_ids: [], state: "result", reason: null,
    copy_id: id, url: null, author: id, posted_at: "2026-01-01T00:00:00.000Z", caption: "cap", media_url: null, match, ...extra,
  });
  const row = (subnet: string) => ({ platform: null, subnet, netuid: null, call_id: null, raw_response_url: null, related_call_ids: [] as string[], state: "not_applicable", reason: "No call was made" });
  const receipt = (copies: unknown[], headwaterId: string | null) =>
    ({
      viral_post: { ...row("local"), author: null, posted_at: null, caption: null, url: null, media_url: null },
      describe: { ...row("chutes"), scene: null, ocr_text: null, queries: [] },
      copies,
      headwater: { ...row("local"), copy_id: headwaterId },
      drift: { ...row("chutes"), label: null, quotes: [], model: null },
      amplifiers: { ...row("desearch"), accounts: [] },
      calls: [],
      searched: { windows: [], sources: [], queries: [], queries_sent: [], queries_unsent: [], not_covered: [], candidates: {} },
    }) as unknown as Parameters<typeof buildList>[0];

  it("never titles a rejected or uncompared candidate an earlier copy, and lists it after the confirmed ones", () => {
    const list = buildList(
      receipt(
        [
          copy("lighthouse", { ...base, method: "none", verified: false, inliers: 4 }),
          copy("scan", { ...base, method: "orb_ransac" }),
          copy("slow", { ...base, method: "not_compared", verified: false }, { state: "not_checked", reason: "Timed out" }),
          copy("origin", { ...base, method: "perceptual_hash" }),
        ],
        "origin",
      ),
    );
    const copies = list.filter((r) => ["lighthouse", "scan", "slow", "origin"].includes(r.key));
    expect(copies.map((r) => r.key)).toEqual(["scan", "origin", "lighthouse", "slow"]);
    expect(copies.map((r) => r.title)).toEqual(["Earlier copy", "Earliest confirmed copy", "Earlier post, not the same image", "Earlier post, not compared"]);
    expect(copies.filter((r) => r.rejected).every((r) => !r.title.startsWith("Earlier copy"))).toBe(true);
    expect(list.find((r) => r.key === "slow")?.reason).toBe("Timed out.");
  });

  it("links every call behind a row, and tags a subnet only on a row that made a call", () => {
    const list = buildList(receipt([copy("a", { ...base, method: "orb_ransac" }, { related_call_ids: ["c_b", "c_a"] })], "a"));
    expect(list.find((r) => r.key === "a")?.callIds).toEqual(["c_a", "c_b"]);
    expect(list.find((r) => r.key === "drift")).toMatchObject({ source: null, callIds: [] });
  });

  it("shows only quotes that were found word for word", () => {
    const r = receipt([], null);
    r.drift = { ...r.drift, state: "result", label: "context_added", call_id: "c9", quotes: [{ side: "viral", text: "said this", verified: true }, { side: "viral", text: "invented", verified: false }] } as typeof r.drift;
    const details = buildList(r).find((x) => x.key === "drift")?.details ?? [];
    expect(details).toHaveLength(1);
    expect(details[0]).toContain("said this");
    expect(details.join(" ")).not.toContain("invented");
  });

  it("carries each post's image reference, and says why spread was not measured when no post time was given", () => {
    const list = buildList(receipt([copy("a", { ...base, method: "orb_ransac" }, { media_url: "https://i.redd.it/a.jpg" })], "a"));
    expect(list.find((r) => r.key === "a")?.mediaUrl).toBe("https://i.redd.it/a.jpg");
    expect(list.find((r) => r.key === "amplifiers")?.reason).toBe("No post time was given, so there is no window after it to measure spread in.");
  });
});

describe("negativeWords", () => {
  const words = (state: string, compared: number, not_compared: number) =>
    negativeWords({ headwater: { state }, searched: { candidates: { compared, not_compared } } } as unknown as Parameters<typeof negativeWords>[0]);

  it("says nothing earlier was found only when every earlier post was compared", () => {
    expect(words("none_found", 0, 0)).toMatchObject({ lede: "No earlier copy found in the searched window", timing: "No copy came back to check against your picture" });
    expect(words("none_found", 3, 0)).toMatchObject({ results: "none the same image", timing: "3 copies checked, none the same image", caveat: expect.stringContaining("nothing earlier turned up") });
  });

  it("names the posts that came back and were never compared", () => {
    const none = words("not_checked", 0, 100);
    expect(none).toMatchObject({
      lede: "No earlier copy could be confirmed in the searched window",
      results: "none confirmed as the same image",
      timing: "100 earlier posts came back, none compared",
    });
    expect(none.caveat).toContain("100 earlier posts turned up and were not compared");
    expect(words("not_checked", 1, 1)).toMatchObject({ timing: "1 copy checked, none the same image; 1 not compared", caveat: expect.stringContaining("1 earlier post turned up and was not compared") });
  });
});

describe("headline", () => {
  it("says the searched dates once", () => {
    const r = {
      headwater: { state: "none_found", reason: "No earlier copy found in the searched window (2025-12-07 to 2026-12-07)." },
      searched: { windows: [{ label: "1d", start: "2026-12-06T07:00:00Z", end: "2026-12-07T07:00:00Z" }, { label: "365d", start: "2025-12-07T07:00:00Z", end: "2026-06-10T07:00:00Z" }] },
    } as unknown as Parameters<typeof headline>[0];
    expect(headline(r)).toEqual({ found: false, text: "No earlier copy found between 7 Dec 2025 and 7 Dec 2026.", reason: null });
  });
});

describe("timingLine", () => {
  const r = (fixture: boolean, verifyMs: number, compared: number) =>
    ({ fixture, timings: { total_ms: 1500, steps: [{ step: "verify", duration_ms: verifyMs }] }, searched: { candidates: { compared } } }) as unknown as Parameters<typeof timingLine>[0];
  it("never presents offline time as speed", () => {
    expect(timingLine(r(false, 100, 2))).toBe("Finished in 1.5 s.");
    expect(timingLine(r(true, 1234, 3))).toBe("Image matching took 1.2 s on this server. The subnet answers are offline, so no total time is shown.");
    expect(timingLine(r(true, 0, 0))).toBeNull();
  });
});

describe("searches", () => {
  const call = (id: string, request: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ call_id: id, subnet: "desearch", endpoint: "GET /twitter", outcome: "ok", request, ...extra });
  it("lists each search with its dates, query and result count, and skips lookups", () => {
    const r = {
      calls: [
        call("c1", { url: "https://api.desearch.ai/twitter/urls?urls=x", body: null }),
        call("c2", { url: "https://api.desearch.ai/twitter?query=eiffel+tower&start_date=2026-11-19T14%3A05%3A00Z&end_date=2026-11-20T14%3A05%3A00Z", body: null }),
        call("c3", { url: "https://x", body: { source: "Reddit", keywords: ["r/all", "eiffel"], start_date: "2026-05-24T14:05:00Z", end_date: "2026-10-21T14:04:59Z" } }, { subnet: "data_universe", endpoint: "POST OnDemandData" }),
        call("c4", { url: "https://api.desearch.ai/web?query=eiffel", body: null }, { endpoint: "GET /web", outcome: "timeout" }),
        call("c5", { url: "https://llm.chutes.ai/v1/chat/completions", body: {} }, { subnet: "chutes" }),
      ],
    } as unknown as Parameters<typeof buildSearches>[0];
    const raws = { c2: { response: { body: [{}, {}] } }, c3: { response: { body: { data: [] } } } };
    const lines = buildSearches(r, raws);
    expect(lines.map((l) => l.callId)).toEqual(["c3", "c4", "c2"]);
    expect(lines[2]).toMatchObject({ platform: "X", query: "eiffel tower", dates: "19 Nov 2026 to 20 Nov 2026", outcome: "2 posts" });
    expect(lines[0]).toMatchObject({ platform: "Reddit, r/all", query: "eiffel", outcome: "0 posts" });
    expect(lines[1]).toMatchObject({ platform: "Web", dates: "any date", outcome: "failed (timeout)" });
  });

  it("groups windows under one platform, subnet and query, labelled as the receipt names them", () => {
    const r = {
      calls: ["2026-12-06", "2026-11-30"].map((d, i) =>
        call(`w${i}`, { url: `https://api.desearch.ai/twitter?query=lighthouse&start_date=${d}T00%3A00%3A00Z&end_date=2026-12-07T00%3A00%3A00Z`, body: null }),
      ),
    } as unknown as Parameters<typeof buildSearches>[0];
    const lines = buildSearches(r, {});
    const groups = groupSearches(lines, [
      { label: "1d", start: "2026-12-06T00:00:00Z" },
      { label: "7d", start: "2026-11-30T00:00:00Z" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.windows.map((w) => w.label)).toEqual(["1d", "7d"]);
  });

  it("labels a search outside the receipt's windows as after the post, and keeps undated web searches in the normal group", () => {
    const r = {
      calls: [
        call("a", { url: "https://api.desearch.ai/twitter?query=tower&start_date=2026-12-06T00%3A00%3A00Z&end_date=2026-12-07T00%3A00%3A00Z", body: null }),
        call("b", { url: "https://api.desearch.ai/twitter?query=tower&start_date=2026-11-20T00%3A00%3A00Z&end_date=2026-11-23T00%3A00%3A00Z", body: null }),
        call("c", { url: "https://api.desearch.ai/web?query=tower", body: null }),
      ],
    } as unknown as Parameters<typeof buildSearches>[0];
    const groups = groupSearches(buildSearches(r, {}), [{ label: "1d", start: "2026-12-06T00:00:00Z" }]);
    expect(groups.map((g) => [g.platform, g.after])).toEqual([["Web", false], ["X", false], ["X", true]]);
  });

  it("lists the dated web index search from its body, counts its pages, and never files it under a window or after the post", () => {
    const body = { query: "tower", count: 10, start_date: "2025-12-07", end_date: "2026-12-06" };
    const r = {
      calls: [call("d", { url: "https://api.desearch.ai/search", body }, { endpoint: "POST /search" })],
      searched: { windows: [{ label: "365d", start: "2025-12-07T00:00:00Z", end: "2026-12-07T00:00:00Z" }] },
    } as unknown as Parameters<typeof buildSearches>[0];
    const lines = buildSearches(r, { d: { response: { body: { results: [{}, {}] } } } });
    expect(lines).toEqual([expect.objectContaining({ platform: "Web", query: "tower", dates: "7 Dec 2025 to 6 Dec 2026", outcome: "2 results" })]);
    expect(windowLines(r, lines)[0]).toMatchObject({ searches: 0, results: 0 });
    expect(groupSearches(lines, []).map((g) => g.after)).toEqual([false]);
  });

  it("gives each reason for an unsent query its own sentence", () => {
    const r = {
      searched: {
        queries_unsent: [
          { query: "a", reason: "per_window_limit" },
          { query: "b", reason: "deadline" },
          { query: "c", reason: "deadline" },
        ],
      },
    } as unknown as Parameters<typeof unsentLines>[0];
    expect(unsentLines(r)).toEqual([
      "1 query was not sent, to stay inside the per-window search budget.",
      "2 queries were not sent, because the search step ran out of time.",
    ]);
  });
});

describe("the upstream line", () => {
  const match = { phash_distance: 2, dhash_distance: 2, inliers: 0, inlier_ratio: null, verified: true, reason: "r", method: "perceptual_hash" };
  const copy = (id: string, at: string, extra: Record<string, unknown> = {}) => ({
    platform: "x", subnet: "desearch", netuid: 22, call_id: `c_${id}`, raw_response_url: `/api/raw/r/c_${id}`, related_call_ids: [], state: "result", reason: null,
    copy_id: id, url: null, author: id, posted_at: at, caption: `caption ${id}`, media_url: null, match, ...extra,
  });
  const row = (subnet: string) => ({ platform: null, subnet, netuid: null, call_id: null, raw_response_url: null, related_call_ids: [] as string[], state: "not_applicable", reason: null });
  const receipt = {
    viral_post: { ...row("desearch"), author: "viral", posted_at: "2026-11-20T00:00:00Z", caption: "full viral caption", url: null, media_url: null },
    describe: { ...row("chutes"), scene: null, ocr_text: null, queries: [] },
    copies: [
      copy("late", "2026-10-01T00:00:00Z"),
      copy("rejected", "2026-09-01T00:00:00Z", { match: { ...match, method: "none", verified: false } }),
      copy("origin", "2026-02-01T00:00:00Z"),
      copy("middle", "2026-08-01T00:00:00Z"),
    ],
    headwater: { ...row("local"), state: "result", copy_id: "origin" },
    drift: { ...row("chutes"), label: null, quotes: [] as { side: string; text: string; verified: boolean }[], model: null },
    amplifiers: { ...row("desearch"), accounts: [] },
    calls: [],
    searched: { windows: [], sources: [], queries: [], queries_sent: [], queries_unsent: [], not_covered: [], candidates: {} },
  } as unknown as Parameters<typeof buildList>[0];

  it("puts the earliest copy on top, the rest oldest first, the traced post at the bottom and the rejected off the line", () => {
    const line = upstream(receipt, buildList(receipt));
    expect(line.headwater?.key).toBe("origin");
    expect(line.between.map((r) => r.key)).toEqual(["middle", "late"]);
    expect(line.traced.key).toBe("viral_post");
    expect(line.setAside.map((r) => r.key)).toEqual(["rejected"]);
  });

  it("leaves no row behind: every row of the list is on the line, set aside, or a section", () => {
    const list = buildList(receipt);
    const line = upstream(receipt, list);
    const shown = [line.headwater, ...line.between, line.traced, ...line.setAside, line.describe, line.drift, line.amplifiers].filter(Boolean).map((r) => r!.key);
    expect(new Set(shown)).toEqual(new Set(list.map((r) => r.key)));
  });

  it("answers then and now with verified quotes, else with the two captions", () => {
    expect(thenAndNow(receipt)).toEqual({ then: "caption origin", now: "full viral caption", quoted: false });
    const quoted = {
      ...receipt,
      drift: { ...receipt.drift, quotes: [{ side: "headwater", text: "not from this week", verified: true }, { side: "viral", text: "made up", verified: false }, { side: "viral", text: "tonight", verified: true }] },
    } as typeof receipt;
    expect(thenAndNow(quoted)).toEqual({ then: "not from this week", now: "tonight", quoted: true });
  });

  it("lists the searched windows oldest first with what came back in each", () => {
    const r = {
      searched: {
        windows: [
          { label: "1d", start: "2026-12-06T00:00:00Z", end: "2026-12-07T00:00:00Z" },
          { label: "365d", start: "2025-12-07T00:00:00Z", end: "2026-06-10T00:00:00Z" },
        ],
      },
    } as unknown as Parameters<typeof windowLines>[0];
    const s = (start: string, outcome: string, platform = "X", source = "SN22 Desearch") => ({ callId: start + outcome + platform, platform, source, endpoint: "GET /twitter", dates: "", query: "q", outcome, start, end: null });
    const lines = windowLines(r, [s("2026-12-06T00:00:00Z", "0 posts"), s("2026-12-06T00:00:00Z", "failed (timeout)"), s("2025-12-07T00:00:00Z", "3 posts"), s("2025-12-07T00:00:00Z", "0 posts", "Reddit, r/all", "SN13 Data Universe"), s("2025-12-07T00:00:00Z", "1 post"), s("2026-01-01T00:00:00Z", "9 posts")]);
    expect(lines).toEqual([
      {
        label: "365d",
        from: "7 Dec 2025",
        to: "10 Jun 2026",
        searches: 3,
        results: 4,
        failed: 0,
        via: "X, Reddit · SN22, SN13",
        callIds: ["2025-12-07T00:00:00Z3 postsX", "2025-12-07T00:00:00Z0 postsReddit, r/all", "2025-12-07T00:00:00Z1 postX"],
      },
      { label: "1d", from: "6 Dec 2026", to: "7 Dec 2026", searches: 2, results: 0, failed: 1, via: "X · SN22", callIds: ["2026-12-06T00:00:00Z0 postsX", "2026-12-06T00:00:00Zfailed (timeout)X"] },
    ]);
  });
});

describe("what was traced", () => {
  it("calls an upload with no post the image, and a link or a post URL the post", () => {
    const post = (url: string | null) => ({ url }) as Receipt["viral_post"];
    expect(tracesPost({ input: { kind: "image_upload" } as Receipt["input"], viral_post: post(null) })).toBe(false);
    expect(tracesPost({ input: { kind: "image_upload" } as Receipt["input"], viral_post: post("https://x.com/a/status/1") })).toBe(true);
    expect(tracesPost({ input: { kind: "x_url" } as Receipt["input"], viral_post: post(null) })).toBe(true);
  });
});

describe("images on the line", () => {
  const viral = (media_url: string | null) => ({ media_url }) as Receipt["viral_post"];
  const upload = { kind: "image_upload", sha256: "a".repeat(64), mime: "image/jpeg", byte_length: 1, filename: "x.jpg" } as Receipt["input"];
  const link = { kind: "x_url", url: "https://x.com/a/status/1" } as Receipt["input"];

  it("serves a sample receipt's invented media URLs from the demo-image route, by reference", () => {
    expect(imageSrc({ fixture: true }, "https://pbs.twimg.com/media/FIXTURE-lighthouse.jpg")).toBe(
      "/api/demo-image?media=https%3A%2F%2Fpbs.twimg.com%2Fmedia%2FFIXTURE-lighthouse.jpg",
    );
  });

  it("shows a live receipt's own media URL, http(s) only", () => {
    expect(imageSrc({ fixture: false }, "https://pbs.twimg.com/media/abc.jpg")).toBe("https://pbs.twimg.com/media/abc.jpg");
    expect(imageSrc({ fixture: false }, "javascript:alert(1)")).toBeNull();
    expect(imageSrc({ fixture: false }, "data:image/png;base64,AAAA")).toBeNull();
    expect(imageSrc({ fixture: false }, null)).toBeNull();
  });

  it("finds the traced image: an upload from the browser first, then the post's media, then a bundled upload by hash", () => {
    expect(tracedImageSrc({ fixture: false, viral_post: viral("https://i.redd.it/a.jpg"), input: link }, null)).toBe("https://i.redd.it/a.jpg");
    // An offline upload shows the browser's own copy: it may not be one of the bundled images.
    expect(tracedImageSrc({ fixture: true, viral_post: viral(null), input: upload }, "blob:http://x/1")).toBe("blob:http://x/1");
    expect(tracedImageSrc({ fixture: true, viral_post: viral(null), input: upload }, null)).toBe(`/api/demo-image?sha256=${"a".repeat(64)}`);
    expect(tracedImageSrc({ fixture: true, viral_post: viral(null), input: link }, "blob:http://x/1")).toBeNull();
    expect(tracedImageSrc({ fixture: false, viral_post: viral(null), input: upload }, "blob:http://localhost/1")).toBe("blob:http://localhost/1");
    expect(tracedImageSrc({ fixture: false, viral_post: viral(null), input: upload }, "https://evil/x.jpg")).toBeNull();
    expect(tracedImageSrc({ fixture: false, viral_post: viral(null), input: link }, null)).toBeNull();
  });
});

describe("splitMark", () => {
  it("splits a caption around the verified words, or gives up when they are not there word for word", () => {
    expect(splitMark("Lightning, 1902, and not from this week.", "not from this week")).toEqual(["Lightning, 1902, and ", "not from this week", "."]);
    expect(splitMark("abc", "x")).toBeNull();
    expect(splitMark(null, "x")).toBeNull();
    expect(splitMark("abc", null)).toBeNull();
  });
});

describe("sampleBannerLead", () => {
  const r = (fixture: boolean, kinds: string[], compared: number) =>
    ({ fixture, fixture_kinds: kinds, searched: { candidates: { compared }, windows: [] }, copies: [] }) as unknown as Receipt;
  it("depends only on how the fixtures were made, so tracing and done say the same thing", () => {
    const handWritten = "Search results and model answers are written by hand; our image matching runs for real on whatever they return.";
    expect(sampleBannerLead(["hand_written"])).toBe(handWritten);
    expect(sampleBannerLead(["hand_written", "recorded"])).toBe(handWritten);
    expect(sampleBannerLead(["recorded"])).toBe("Subnet answers are earlier recordings of real calls; our image matching runs for real on whatever they return.");
  });

  it("the disclosure opens the same way before and after the receipt exists", () => {
    expect(sampleBannerText(r(true, ["hand_written"], 6))!.startsWith(sampleBannerStart(["hand_written"]))).toBe(true);
    expect(sampleBannerText(r(true, ["recorded"], 6))!.startsWith(sampleBannerStart(["recorded"]))).toBe(true);
  });
});

describe("callLabels", () => {
  const windows = [
    { label: "1d", start: "2026-11-19T14:05:00Z" },
    { label: "30d", start: "2026-10-21T14:05:00Z" },
  ];
  const tw = (id: string, query: string, start: string) => ({
    call_id: id,
    endpoint: "GET /twitter",
    request: { url: `https://api.desearch.ai/twitter?query=${encodeURIComponent(query)}&start_date=${encodeURIComponent(start)}` },
  });
  it("prints the real path", () => {
    const labels = callLabels(
      [
        { call_id: "a", endpoint: "GET /twitter/urls", request: { url: "https://api.desearch.ai/twitter/urls?urls=x" } },
        { call_id: "b", endpoint: "POST /v1/chat/completions", request: { url: "https://llm.chutes.ai/v1/chat/completions", body: {} } },
        { call_id: "c", endpoint: "local:upload", request: { url: "local:upload" } },
      ],
      windows,
    );
    expect([...labels.values()]).toEqual(["GET /twitter/urls", "POST /v1/chat/completions", "local record"]);
  });
  it("tells a pair apart by its window, else its query, else its account", () => {
    expect([...callLabels([tw("a", "q", "2026-10-21T14:05:00Z"), tw("b", "q", "2026-11-20T14:05:00Z")], windows).values()]).toEqual([
      "GET /twitter · 30d",
      "GET /twitter · after",
    ]);
    expect([...callLabels([tw("a", "lightning eiffel", "2026-11-19T14:05:00Z"), tw("b", "eiffel storm", "2026-11-19T14:05:00Z")], windows).values()]).toEqual([
      "GET /twitter · “lightning eiffel”",
      "GET /twitter · “eiffel storm”",
    ]);
    const user = (id: string, name: string) => ({ call_id: id, endpoint: "GET /twitter/user/posts", request: { url: `https://api.desearch.ai/twitter/user/posts?username=${name}` } });
    expect([...callLabels([user("a", "one"), user("b", "two")], windows).values()]).toEqual(["GET /twitter/user/posts · one", "GET /twitter/user/posts · two"]);
    expect([...callLabels([user("a", "one"), user("b", "one")], windows).values()]).toEqual(["GET /twitter/user/posts · 1 of 2", "GET /twitter/user/posts · 2 of 2"]);
  });
});

describe("imageAlt", () => {
  it("names the post without doubling the article", () => {
    expect(imageAlt("example_viral", "The post you traced")).toBe("Image in the post you traced");
    expect(imageAlt(null, "The image you traced")).toBe("Image in the image you traced");
    expect(imageAlt("example_archive", "Earliest confirmed copy")).toBe("Image in the earliest confirmed copy");
    expect(imageAlt("example_archive")).toBe("Image in example_archive’s post");
    expect(imageAlt(null)).toBe("Image in this post");
  });
});

describe("splitSetAside", () => {
  const row = (key: string, reason: string | null) => ({ key, state: reason === null ? "result" : "not_checked", reason }) as unknown as Parameters<typeof splitSetAside>[0][number];

  it("keeps rejected copies as rows and folds every uncompared one under the reason it shares", () => {
    const same = "Not compared: the viral image could not be downloaded.";
    const { rejected, notCompared } = splitSetAside([row("no", null), ...Array.from({ length: 30 }, (_, i) => row(`p${i}`, same))]);
    expect(rejected.map((r) => r.key)).toEqual(["no"]);
    expect(notCompared).toHaveLength(1);
    expect(notCompared[0]).toMatchObject({ reason: "The viral image could not be downloaded.", varies: false });
    expect(notCompared[0]!.rows).toHaveLength(30);
  });

  it("groups by the shared reason when only the detail differs, and loses no row", () => {
    const { notCompared } = splitSetAside([
      row("a", "Not compared: the image could not be loaded (HTTP 404)."),
      row("b", "Not compared: the image could not be loaded (HTTP 403)."),
      row("c", "Not compared: no answer within the 12 s per-candidate limit."),
    ]);
    expect(notCompared.map((g) => [g.reason, g.varies, g.rows.length])).toEqual([
      ["The image could not be loaded.", true, 2],
      ["No answer within the 12 s per-candidate limit.", false, 1],
    ]);
  });
});

describe("datedPages", () => {
  const lead = (published_date: string | null, link = "https://www.example.org/a") => ({ title: "T", link, snippet: "", published_date, call_id: "c9", raw_response_url: "/api/raw/r/c9" });
  const of = (...web_leads: unknown[]) => datedPages({ web_leads } as unknown as Parameters<typeof datedPages>[0]);

  it("shows only pages with a date, and points at the search that found them", () => {
    const found = of(lead("2026-02-10"), lead(null), lead("2026-02-11", "javascript:alert(1)"));
    expect(found?.pages).toEqual([{ title: "T", link: "https://www.example.org/a", site: "example.org", day: "10 Feb 2026" }]);
    expect(found?.row).toMatchObject({ platform: "Web", source: "SN22 Desearch", callIds: ["c9"] });
  });

  it("is null when no page has a date", () => {
    expect(of(lead(null))).toBeNull();
  });
});
