import { describe, expect, it } from "vitest";

import { buildList, buildSearches, groupSearches, unsentLines, formatGap, formatWhen, headline, matchLine, thenAndNow, timingLine, upstream, windowLines } from "./receipt-list";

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
    expect(formatGap(25_127_100_000)).toBe("10 months");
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
    expect(matchLine({ ...base, method: "not_compared", verified: false, reason: "Not compared: timeout" })).toEqual({ confirmed: false, text: "Not compared: timeout" });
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
  it("never presents replay time as speed", () => {
    expect(timingLine(r(false, 100, 2))).toBe("Finished in 1.5 s.");
    expect(timingLine(r(true, 1234, 3))).toMatch(/^Image matching took 1\.2 s on this server\..*replayed/);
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
    const s = (start: string, outcome: string) => ({ callId: start + outcome, platform: "X", source: "SN22 Desearch", endpoint: "GET /twitter", dates: "", query: "q", outcome, start, end: null });
    const lines = windowLines(r, [s("2026-12-06T00:00:00Z", "0 posts"), s("2026-12-06T00:00:00Z", "failed (timeout)"), s("2025-12-07T00:00:00Z", "3 posts"), s("2026-01-01T00:00:00Z", "9 posts")]);
    expect(lines).toEqual([
      { label: "365d", from: "7 Dec 2025", to: "10 Jun 2026", searches: 1, results: 3, failed: 0 },
      { label: "1d", from: "6 Dec 2026", to: "7 Dec 2026", searches: 2, results: 0, failed: 1 },
    ]);
  });
});
