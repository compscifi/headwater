import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChutesAdapter } from "../src/adapters/chutes.ts";
import { DataUniverseAdapter } from "../src/adapters/dataUniverse.ts";
import { DesearchAdapter } from "../src/adapters/desearch.ts";
import { ItsAiAdapter } from "../src/adapters/itsAi.ts";
import { DEFAULT_BUDGET } from "../src/budget.ts";
import type { TraceEvent } from "../src/events.ts";
import { MemoryRawStore } from "../src/rawStore.ts";
import { Copy, NOT_COVERED, Receipt } from "../src/schema.ts";
import { AdapterCallError, type CallContext } from "../src/adapter.ts";
import { createAdapters, fixtureVerifyMatch, matcherVerifyMatch, unavailableVerifyMatch, type MatcherModule } from "../src/setup.ts";
import { traceReceipt, type TraceAdapters, type TraceInput, type TraceOptions, type VerifyMatch } from "../src/trace.ts";
import { httpFetchImage } from "../src/fetchImage.ts";
import { FIXED_NOW, hang, json, loopbackServer, scriptedFetch } from "./helpers.ts";

const VIRAL_URL = "https://x.com/example_viral/status/1991000000000000001";
const VIRAL_CAPTION = "BREAKING: a shark is swimming down the flooded highway right now. Stay off the roads tonight.";

function scenarioAdapters(s: { desearch?: string; du?: string; chutes?: string; itsAi?: string | null }): TraceAdapters {
  return {
    desearch: new DesearchAdapter({ mode: "fixture", scenario: s.desearch ?? "recycled-photo" }),
    dataUniverse: new DataUniverseAdapter({ mode: "fixture", scenario: s.du ?? "recycled-photo" }),
    chutes: new ChutesAdapter({ mode: "fixture", scenario: s.chutes ?? "recycled-photo" }),
    itsAi: s.itsAi ? new ItsAiAdapter({ mode: "fixture", scenario: s.itsAi }) : null,
  };
}

async function run(input: TraceInput, adapters: TraceAdapters, matcherScenario = "recycled-photo", extra: Partial<TraceOptions> = {}) {
  const events: TraceEvent[] = [];
  const rawStore = new MemoryRawStore();
  const receipt = await traceReceipt(input, {
    adapters,
    verifyMatch: fixtureVerifyMatch(matcherScenario),
    rawStore,
    onEvent: (e) => events.push(e),
    now: () => FIXED_NOW,
    receiptId: "rcpt_fixture",
    ...extra,
  });
  return { receipt, events, rawStore };
}

/** Every row object in a receipt that carries provenance. */
function rows(r: Receipt) {
  return [r.viral_post, r.describe, ...r.copies, r.headwater, r.drift, r.text_check, r.amplifiers];
}

describe("end-to-end fixture trace: recycled photo from an X link", () => {
  it("finds the headwater, labels the drift, and links every result row to a stored raw call", async () => {
    const { receipt, rawStore } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}));

    expect(() => Receipt.parse(receipt)).not.toThrow();
    expect(receipt.mode).toBe("fixture");
    expect(receipt.viral_post.state).toBe("result");
    expect(receipt.viral_post.caption).toBe(VIRAL_CAPTION);
    expect(receipt.reference_time).toBe("2026-11-20T14:05:00.000Z");

    // Headwater: the artist's February post, found in the 365-day window.
    expect(receipt.headwater.state).toBe("result");
    expect(receipt.headwater.author).toBe("example_artist");
    expect(receipt.headwater.posted_at).toBe("2026-02-02T18:20:00.000Z");
    expect(receipt.headwater.subnet).toBe("desearch");
    expect(receipt.headwater.netuid).toBe(22);

    // Copies come from both search subnets, are ordered by time, and the non-match is kept but unverified.
    expect(receipt.copies.map((c) => c.posted_at)).toEqual([...receipt.copies.map((c) => c.posted_at)].sort());
    const subnets = new Set(receipt.copies.map((c) => c.subnet));
    expect(subnets).toEqual(new Set(["desearch", "data_universe"]));
    expect(receipt.copies.find((c) => c.platform === "reddit")?.match.verified).toBe(true);
    expect(receipt.copies.find((c) => c.author === "example_aquarium")?.match.verified).toBe(false);
    expect(receipt.searched.candidates).toMatchObject({ verified: 5, compared: 6 });

    // Drift: the invented quote is rejected by the local check; the real ones pass.
    expect(receipt.drift.state).toBe("result");
    expect(receipt.drift.label).toBe("context_removed");
    expect(receipt.drift.quotes).toEqual([
      { side: "headwater", text: "Digital art, not a real photo.", verified: true },
      { side: "viral", text: "a shark is swimming down the flooded highway right now", verified: true },
      { side: "viral", text: "This photo is completely real", verified: false },
    ]);

    // It's AI is off by default and says why.
    expect(receipt.text_check.state).toBe("not_applicable");
    expect(receipt.text_check.reason).toMatch(/Enterprise/);

    // Amplifiers: only accounts posting after the viral post, largest first, each sampled through Desearch user posts.
    // example_reposter posted before the viral post, so it is an earlier carrier (a copy), not an amplifier.
    expect(receipt.amplifiers.accounts.map((a) => a.username)).toEqual(["example_bigaccount", "example_newsdesk"]);
    expect(receipt.amplifiers.window).toEqual({ start: "2026-11-20T14:05:00Z", end: "2026-11-23T14:05:00Z" });
    expect(receipt.amplifiers.images_verified).toBe(false);
    const forward = receipt.calls.find((c) => c.call_id === receipt.amplifiers.call_id);
    expect(forward?.endpoint).toBe("GET /twitter");
    expect(forward?.request.url).toContain("start_date=2026-11-20T14%3A05%3A00Z");
    expect(forward?.request.url).toContain("is_image=true");
    expect(receipt.amplifiers.accounts.every((a) => a.recent_posts_sampled !== null)).toBe(true);
    expect(receipt.amplifiers.mention_curve.at(-1)?.x).toBe(2);

    // Web leads: the dated page first, from one index search that ends the day before the post; then the undated search's page.
    expect(receipt.web_leads.map((l) => [l.link, l.published_date])).toEqual([
      ["https://news.example.org/shark-highway-art", "2026-02-10"],
      ["https://factcheck.example.org/flooded-highway-shark", null],
    ]);
    const index = receipt.calls.filter((c) => c.endpoint === "POST /search");
    expect(index).toHaveLength(1);
    expect(index[0]?.request.body).toMatchObject({ query: receipt.searched.queries[0], start_date: "2025-11-20", end_date: "2026-11-19" });
    expect(receipt.web_leads[0]?.call_id).toBe(index[0]?.call_id);
    expect(receipt.searched.not_covered).toEqual([...NOT_COVERED]);

    // Every result row has a call id and a raw response that really exists in the store.
    for (const row of rows(receipt)) {
      if (row.state !== "result") continue;
      expect(row.call_id).toBeTruthy();
      expect(row.raw_response_url).toBeTruthy();
      const call = receipt.calls.find((c) => c.call_id === row.call_id);
      expect(call, `call ${row.call_id}`).toBeDefined();
      expect(call?.raw_response_url).toBe(row.raw_response_url);
      expect(await rawStore.get("rcpt_fixture", row.call_id!)).not.toBeNull();
    }
    for (const call of receipt.calls) {
      expect(call.mode === "fixture" || call.mode === "local").toBe(true);
      if (call.mode === "fixture") expect(call.fixture_source).toMatch(/hand-written/);
    }

    // Cost: replayed fixtures never count as reported or estimated spend.
    expect(receipt.cost.reported_usd).toBe(0);
    expect(receipt.cost.estimated_usd).toBe(0);
    expect(receipt.calls.every((c) => c.cost_source === "fixture" || c.cost_source === null)).toBe(true);

    // Budget caps hold.
    expect(receipt.calls.filter((c) => c.endpoint === "GET /twitter").length).toBeLessThanOrEqual(DEFAULT_BUDGET["desearch.x_search"]);
    expect(receipt.calls.filter((c) => c.subnet === "data_universe").length).toBeLessThanOrEqual(DEFAULT_BUDGET["data_universe.on_demand"]);
  });

  it("round-trips through JSON and the schema unchanged", async () => {
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}));
    const again = Receipt.parse(JSON.parse(JSON.stringify(receipt)));
    expect(again).toEqual(receipt);
  });

  it("streams typed events: rows start before they finish, every call is announced, done comes last", async () => {
    const { receipt, events } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}));
    expect(events[0]).toMatchObject({ type: "receipt_started", receipt_id: "rcpt_fixture", input: { kind: "x_url", url: VIRAL_URL } });
    const last = events.at(-1);
    expect(last?.type).toBe("done");
    const callEvents = events.filter((e) => e.type === "call_recorded");
    expect(callEvents).toHaveLength(receipt.calls.length);
    for (const row of ["viral_post", "describe", "drift", "amplifiers"]) {
      const started = events.findIndex((e) => e.type === "row_started" && e.row === row);
      const finished = events.findIndex((e) => e.type === "row_result" && e.row === row);
      expect(started, row).toBeGreaterThanOrEqual(0);
      expect(finished, row).toBeGreaterThan(started);
    }
    const copyResults = events.filter((e) => e.type === "row_result" && e.row.startsWith("copy."));
    expect(copyResults).toHaveLength(receipt.copies.length);
    for (const e of copyResults) if (e.type === "row_result") expect(() => Copy.parse(e.data)).not.toThrow();
  });

  it("every copy.* row_started carries the candidate it compares and the calls that found it (demo-eiffel)", async () => {
    const { receipt, events } = await run(
      { kind: "image_url", url: "https://images.example/viral.jpg", caption: "Lightning on the Eiffel Tower tonight", posted_at: "2026-11-20T14:05:00Z" },
      scenarioAdapters({ chutes: "demo-eiffel", desearch: "demo-eiffel", du: "demo-eiffel" }),
      "recycled-photo",
    );
    const starts = events.flatMap((e) => (e.type === "row_started" && e.row.startsWith("copy.") ? [e] : []));
    expect(starts.length).toBe(receipt.copies.length);
    expect(starts.length).toBeGreaterThan(0);
    for (const e of starts) {
      const copy = receipt.copies.find((c) => `copy.${c.copy_id}` === e.row)!;
      expect(e.data).toEqual({
        platform: copy.platform,
        subnet: copy.subnet,
        netuid: copy.netuid,
        call_id: copy.call_id,
        related_call_ids: copy.related_call_ids,
        author: copy.author,
        posted_at: copy.posted_at,
        caption: copy.caption,
        media_url: copy.media_url,
        url: copy.url,
      });
      expect(typeof (e.data as { posted_at: unknown }).posted_at).toBe("string");
      expect((e.data as { media_url: unknown }).media_url).not.toBeUndefined();
      // The call that found it was recorded before the comparison started, so the page can link it at once.
      const callId = (e.data as { call_id: string }).call_id;
      const recorded = events.findIndex((x) => x.type === "call_recorded" && x.call.call_id === callId);
      expect(recorded).toBeGreaterThanOrEqual(0);
      expect(recorded).toBeLessThan(events.indexOf(e));
    }
  });

  it("scores captions through It's AI when enabled, and says when a caption is too short", async () => {
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({ itsAi: "recycled-photo" }));
    expect(receipt.text_check.state).toBe("result");
    expect(receipt.text_check.items).toEqual([
      expect.objectContaining({ target: "viral", score: null, reason: expect.stringMatching(/Too short to judge \(\d+ characters/) }),
      expect.objectContaining({ target: "headwater", score: 0.08 }),
    ]);
    expect(receipt.text_check.netuid).toBe(32);
  });
});

describe("honest negatives and fallbacks", () => {
  it("a fresh photo: no earlier copy found, and the receipt lists what was searched", async () => {
    const bytes = new TextEncoder().encode("pretend jpeg bytes for a photo we took ourselves");
    const { receipt } = await run(
      { kind: "image_upload", bytes, mime: "image/jpeg", filename: "fog.jpg", caption: "Morning fog over the reservoir trail, taken on my walk today" },
      scenarioAdapters({ desearch: "fresh-photo", du: "fresh-photo", chutes: "fresh-photo" }),
      "fresh-photo",
    );
    expect(() => Receipt.parse(receipt)).not.toThrow();
    expect(receipt.input.kind).toBe("image_upload");
    expect(receipt.viral_post.subnet).toBe("local");
    expect(receipt.headwater.state).toBe("none_found");
    expect(receipt.headwater.reason).toBe("No earlier copy found in the searched window (2025-12-06 to 2026-12-06).");
    expect(receipt.copies).toEqual([]);
    expect(receipt.drift.state).toBe("not_applicable");
    expect(receipt.amplifiers).toMatchObject({
      state: "not_applicable",
      reason: "The post's time is not known, so there is no window after it to measure spread in",
    });
    expect(receipt.searched.windows.map((w) => w.label)).toEqual(["1d", "7d", "30d", "180d", "365d"]);
    expect(receipt.searched.queries).toEqual(["fog reservoir trail", "misty reservoir morning", "foggy lake trail"]);
    expect(receipt.searched.queries_sent).toEqual([
      "fog reservoir trail",
      "reservoir (fog OR trail OR misty)",
      "reservoir (morning OR foggy OR lake)",
      "reservoir trail",
      "misty reservoir morning",
    ]);
    const asked = receipt.calls.flatMap((c) => {
      const keywords = (c.request.body as { keywords?: string[] } | null)?.keywords;
      if (c.subnet === "data_universe") return [(keywords ?? []).filter((k) => !k.startsWith("r/")).join(" ")];
      return c.subnet === "desearch" ? [new URL(c.request.url).searchParams.get("query")] : [];
    });
    for (const q of receipt.searched.queries_sent) expect(asked).toContain(q);
    expect(asked).not.toContain("foggy lake trail");
    expect(receipt.searched.queries_unsent).toEqual([{ query: "foggy lake trail", reason: "per_window_limit" }]);
    const duKeywords = receipt.calls
      .filter((c) => c.subnet === "data_universe")
      .map((c) => (c.request.body as { keywords?: string[] } | null)?.keywords)
      .filter((k): k is string[] => Array.isArray(k));
    expect(duKeywords.length).toBeGreaterThan(0);
    for (const k of duKeywords) expect(k.filter((w) => !w.startsWith("r/")).join(" ")).toBe("reservoir trail");
    expect(receipt.searched.not_covered).toEqual(["Facebook", "Instagram", "TikTok", "Telegram"]);
    const bySource = Object.fromEntries(receipt.searched.sources.map((s) => [`${s.subnet}/${s.platform}`, s]));
    expect(bySource["desearch/x"]).toMatchObject({ calls: 15, failed_calls: 0, state: "result" });
    const web = receipt.searched.sources.filter((s) => s.platform === "web").map((s) => [s.endpoint, s.calls, s.state]);
    expect(web).toEqual([
      ["GET /web", 2, "result"],
      ["POST /search", 1, "result"],
    ]);
    expect(bySource["data_universe/x"]).toMatchObject({ calls: 2, state: "result" });
    expect(bySource["data_universe/reddit"]).toMatchObject({ calls: 2, state: "result" });
    // The upload row links its local record, which holds the hash, not the image.
    const local = receipt.calls.find((c) => c.call_id === receipt.viral_post.call_id);
    expect(local?.mode).toBe("local");
  });

  it("no Desearch: the queries only it would have sent are recorded as unsent for that reason", async () => {
    const bytes = new TextEncoder().encode("pretend jpeg bytes for a photo we took ourselves");
    const { receipt } = await run(
      { kind: "image_upload", bytes, mime: "image/jpeg", filename: "fog.jpg", caption: "Morning fog over the reservoir trail, taken on my walk today" },
      { ...scenarioAdapters({ du: "fresh-photo", chutes: "fresh-photo" }), desearch: null },
      "fresh-photo",
    );
    expect(receipt.searched.queries_sent).toEqual(["reservoir trail"]);
    expect(receipt.searched.queries_unsent).toEqual([
      { query: "fog reservoir trail", reason: "no_adapter" },
      { query: "misty reservoir morning", reason: "no_adapter" },
      { query: "foggy lake trail", reason: "no_adapter" },
    ]);
  });

  it("Chutes down: queries come from caption keywords, drift is skipped, and the receipt says so", async () => {
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({ chutes: "chutes-down" }));
    expect(() => Receipt.parse(receipt)).not.toThrow();
    expect(receipt.describe.state).toBe("not_checked");
    expect(receipt.describe.reason).toBe("Chutes (SN64) did not answer in time");
    expect(receipt.describe.query_source).toBe("caption_keywords");
    expect(receipt.describe.call_id).toBeTruthy();
    expect(receipt.searched.queries[0]).toBe("swimming flooded highway");
    expect(receipt.notes.some((n) => n.includes("caption keywords alone"))).toBe(true);
    expect(receipt.drift.state).not.toBe("result");
    expect(receipt.calls.filter((c) => c.subnet === "chutes")).toHaveLength(1);
  });

  it("Desearch down: Data Universe alone drives the trace, and the receipt says so", async () => {
    const bytes = new TextEncoder().encode("viral image bytes");
    const { receipt } = await run(
      { kind: "image_upload", bytes, mime: "image/jpeg", caption: VIRAL_CAPTION, posted_at: "2026-11-20T14:05:00Z" },
      scenarioAdapters({ desearch: "desearch-down" }),
    );
    expect(() => Receipt.parse(receipt)).not.toThrow();
    expect(receipt.notes).toContain("Desearch (SN22) did not answer, so the trace used Data Universe (SN13) alone.");
    const desearchX = receipt.searched.sources.find((s) => s.subnet === "desearch" && s.platform === "x");
    expect(desearchX).toMatchObject({ state: "not_checked", reason: "Desearch (SN22) returned an error (HTTP 503)" });
    expect(receipt.headwater.state).toBe("result");
    expect(receipt.headwater.subnet).toBe("data_universe");
    expect(receipt.headwater.platform).toBe("reddit");
    expect(receipt.headwater.netuid).toBe(13);
  });

  it("no search source configured: the headwater is not_checked, never none_found", async () => {
    const { receipt } = await run(
      { kind: "text", text: VIRAL_CAPTION, posted_at: "2026-11-20T14:05:00Z" },
      { desearch: null, dataUniverse: null, chutes: new ChutesAdapter({ mode: "fixture", scenario: "recycled-photo" }), itsAi: null },
    );
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.searched.sources.every((s) => s.state === "not_applicable")).toBe(true);
    expect(receipt.amplifiers.state).toBe("not_checked");
  });
});

describe("receipt schema", () => {
  it("rejects a result row without a call id or raw link, and a non-result row without a reason", async () => {
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}));
    const broken = structuredClone(receipt);
    broken.headwater.call_id = null;
    expect(Receipt.safeParse(broken).success).toBe(false);
    const broken2 = structuredClone(receipt);
    broken2.copies[0]!.raw_response_url = null;
    expect(Receipt.safeParse(broken2).success).toBe(false);
    const broken3 = structuredClone(receipt);
    broken3.text_check.reason = null;
    expect(Receipt.safeParse(broken3).success).toBe(false);
  });
});

describe("live setup", () => {
  it("names every missing key at once", () => {
    expect(() => createAdapters({ mode: "live", env: { CHUTES_API_KEY: "x" } })).toThrow(
      "live mode needs these environment variables: DESEARCH_API_KEY, MACROCOSMOS_API_KEY (see core/.env.example)",
    );
    expect(() => createAdapters({ mode: "live", env: { DESEARCH_API_KEY: "a", MACROCOSMOS_API_KEY: "b", CHUTES_API_KEY: "c", ITSAI_ENABLED: "1" } })).toThrow(
      /ITSAI_API_KEY/,
    );
  });
});

describe("fixture data never reads as live", () => {
  const upload = (caption: string) => ({
    kind: "image_upload" as const,
    bytes: new TextEncoder().encode("viral image bytes"),
    mime: "image/jpeg",
    caption,
    posted_at: "2026-11-20T14:05:00Z",
  });
  const scenarios: [string, TraceInput, Parameters<typeof scenarioAdapters>[0], string][] = [
    ["recycled-photo", { kind: "x_url", url: VIRAL_URL }, {}, "recycled-photo"],
    ["fresh-photo", upload("Morning fog over the reservoir trail, taken on my walk today"), { desearch: "fresh-photo", du: "fresh-photo", chutes: "fresh-photo" }, "fresh-photo"],
    ["chutes-down", { kind: "x_url", url: VIRAL_URL }, { chutes: "chutes-down" }, "recycled-photo"],
    ["desearch-down", upload(VIRAL_CAPTION), { desearch: "desearch-down" }, "recycled-photo"],
  ];

  it.each(scenarios)("%s: no reported or estimated spend, the receipt is badged as fixture", async (_name, input, s, matcher) => {
    const { receipt } = await run(input, scenarioAdapters(s), matcher);
    expect(receipt.cost.reported_usd).toBe(0);
    expect(receipt.cost.estimated_usd).toBe(0);
    expect(receipt.cost.unpriced_calls).toBe(0);
    expect(receipt.mode).toBe("fixture");
    expect(receipt.fixture).toBe(true);
    expect(receipt.fixture_kinds).toEqual(["hand_written"]);
  });

  it("keeps the replayed arithmetic apart in fixture_usd", async () => {
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}));
    expect(receipt.cost.fixture_usd).toBeGreaterThan(0);
  });

  it("a receipt with no subnet call is local, not live", async () => {
    const { receipt } = await run({ kind: "x_url", url: "https://x.com/notapost" }, scenarioAdapters({}));
    expect(receipt.calls.every((c) => c.mode === "local")).toBe(true);
    expect(receipt.mode).toBe("local");
    expect(receipt.fixture).toBe(false);
    expect(receipt.amplifiers.reason).toBe("Nothing could be searched: there were no queries");
  });
});

describe("the honest negative only when everything was searched and compared", () => {
  const FRESH = { desearch: "fresh-photo", du: "fresh-photo", chutes: "fresh-photo" };
  const freshUpload: TraceInput = {
    kind: "image_upload",
    bytes: new TextEncoder().encode("pretend jpeg bytes for a photo we took ourselves"),
    mime: "image/jpeg",
    caption: "Morning fog over the reservoir trail, taken on my walk today",
  };

  it("no matcher connected: candidates are kept as not compared, and no 'nothing found' is claimed", async () => {
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}), "recycled-photo", {
      verifyMatch: unavailableVerifyMatch,
    });
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.headwater.reason).toBe("6 earlier candidates were not compared: image matcher unavailable");
    expect(receipt.copies).toHaveLength(6);
    for (const c of receipt.copies) {
      expect(c.state).toBe("not_checked");
      expect(c.match).toMatchObject({ method: "not_compared", verified: false });
      expect(c.reason).toBe("Not compared: image matcher not connected");
    }
    expect(receipt.searched.candidates).toMatchObject({ comparable: 6, compared: 0, not_compared: 6, verified: 0 });
    expect(receipt.drift.state).toBe("not_applicable");
  });

  it("verify deadline reached before any comparison finished", async () => {
    const hangs: VerifyMatch = (_v, _c, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}), "recycled-photo", {
      verifyMatch: hangs,
      stepTimeoutsMs: { verify: 30 },
    });
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.headwater.reason).toBe("6 earlier candidates were not compared: verify deadline reached after 0 of 6");
    expect(receipt.copies.every((c) => c.state === "not_checked" && c.reason === "Not compared: the verify step deadline (30 ms) passed")).toBe(true);
  });

  it("a candidate that hangs past the per-candidate limit is not compared, not rejected", async () => {
    const hangs: VerifyMatch = (_v, _c, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}), "recycled-photo", {
      verifyMatch: hangs,
      limits: { verifyTimeoutMs: 20 },
    });
    expect(receipt.headwater.reason).toBe("6 earlier candidates were not compared: 6 hit the 0.02 s per-candidate limit");
  });

  it("the oldest window failed on every source", async () => {
    const oldestStart = "2025-12-06T12:00:00Z";
    const fail = (subnet: "desearch" | "data_universe") =>
      new AdapterCallError("http", subnet, "HTTP 503: unavailable", null);
    class FlakyDesearch extends DesearchAdapter {
      override searchX(ctx: CallContext, p: Parameters<DesearchAdapter["searchX"]>[1]) {
        return p.start_date === oldestStart ? Promise.reject(fail("desearch")) : super.searchX(ctx, p);
      }
    }
    class FlakyDu extends DataUniverseAdapter {
      override onDemand(ctx: CallContext, p: Parameters<DataUniverseAdapter["onDemand"]>[1]) {
        return p.start_date === oldestStart ? Promise.reject(fail("data_universe")) : super.onDemand(ctx, p);
      }
    }
    const adapters: TraceAdapters = {
      ...scenarioAdapters(FRESH),
      desearch: new FlakyDesearch({ mode: "fixture", scenario: "fresh-photo" }),
      dataUniverse: new FlakyDu({ mode: "fixture", scenario: "fresh-photo" }),
    };
    const { receipt } = await run(freshUpload, adapters, "fresh-photo");
    expect(receipt.searched.windows.at(-1)?.start).toBe(oldestStart);
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.headwater.reason).toBe("The 365-day window failed on every source");
    expect(receipt.amplifiers.mention_curve[0]).toMatchObject({ start: oldestStart, x: null, reddit: null });
  });

  it("an unreadable candidate image is not compared, and a later confirmed copy is named with a caveat", async () => {
    const replay = fixtureVerifyMatch("recycled-photo");
    const verifyMatch: VerifyMatch = async (viral, candidate, signal) => {
      if (candidate.url === "https://pbs.twimg.com/media/FIXTURE-artist-original.jpg") {
        throw Object.assign(new Error("HTTP 404 for https://pbs.twimg.com/media/FIXTURE-artist-original.jpg"), { name: "ImageInputError" });
      }
      return replay(viral, candidate, signal);
    };
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}), "recycled-photo", { verifyMatch });
    const artist = receipt.copies.find((c) => c.author === "example_artist");
    expect(artist).toMatchObject({ state: "not_checked", match: { method: "not_compared", verified: false } });
    expect(artist?.reason).toMatch(/^Not compared: the image could not be loaded \(HTTP 404/);
    expect(receipt.headwater.state).toBe("result");
    expect(receipt.headwater.author).not.toBe("example_artist");
    expect(receipt.notes).toContain(
      "This is the earliest confirmed copy found, but 1 earlier candidate was not compared, so an earlier copy may exist.",
    );
  });

  it("evidence that claims verified without a confirming method is not accepted", async () => {
    const verifyMatch: VerifyMatch = async () => ({
      method: "none",
      phash_distance: 40,
      dhash_distance: 40,
      inliers: 3,
      inlier_ratio: 0.1,
      verified: true,
      reason: "inconsistent",
    });
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}), "recycled-photo", { verifyMatch });
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.copies.every((c) => c.match.method === "not_compared")).toBe(true);
    expect(receipt.headwater.reason).toBe("6 earlier candidates were not compared: 6 matcher errors");
  });

  it("says how many earlier posts had no image and could not be compared", async () => {
    class TextOnlyDesearch extends DesearchAdapter {
      override async searchX(ctx: CallContext, p: Parameters<DesearchAdapter["searchX"]>[1]) {
        const out = await super.searchX(ctx, p);
        const textOnly = {
          platform: "x" as const,
          id: "1980000000000000009",
          url: "https://x.com/example_text_only/status/1980000000000000009",
          author: "example_text_only",
          author_followers: 5,
          posted_at: "2026-06-01T00:00:00.000Z",
          text: "Fog over the reservoir trail this morning",
          media: [],
          subnet: "desearch" as const,
          call_id: out.result.call.call_id,
          raw_response_url: out.result.call.raw_response_url ?? "",
        };
        return { ...out, posts: [...out.posts, textOnly] };
      }
    }
    const adapters = { ...scenarioAdapters(FRESH), desearch: new TextOnlyDesearch({ mode: "fixture", scenario: "fresh-photo" }) };
    const { receipt } = await run(freshUpload, adapters, "fresh-photo");
    expect(receipt.headwater.state).toBe("none_found");
    expect(receipt.headwater.reason).toBe(
      "No earlier copy found in the searched window (2025-12-06 to 2026-12-06). 1 earlier post had no image and could not be compared.",
    );
    expect(receipt.copies).toEqual([]);
  });

  it("names a platform that was never searched in an otherwise honest negative", async () => {
    const { receipt } = await run(freshUpload, { ...scenarioAdapters(FRESH), dataUniverse: null }, "fresh-photo");
    expect(receipt.headwater.state).toBe("none_found");
    expect(receipt.headwater.reason).toBe("No earlier copy found in the searched window (2025-12-06 to 2026-12-06). Reddit was not searched.");
  });
});

describe("matcher package contract", () => {
  // Copied from matcher/src/verify.ts and image.ts on origin/lead/matcher, so a signature change breaks typecheck here.
  interface PackageMatchEvidence {
    method: string;
    phash_distance: number;
    dhash_distance: number;
    inliers: number;
    inlier_ratio: number;
    verified: boolean;
    reason: string;
  }
  type PackageImageInput = Buffer | Uint8Array | string | URL;
  type PackageVerifyMatch = (
    viral: PackageImageInput,
    candidate: PackageImageInput,
    opts?: { maxBytes?: number; timeoutMs?: number; allowPrivateHosts?: boolean },
  ) => Promise<PackageMatchEvidence>;

  it("wraps the package's verifyMatch and hands it bytes only, never a URL", async () => {
    const seen: unknown[][] = [];
    const verifyMatch: PackageVerifyMatch = async (viral, candidate, opts) => {
      seen.push([viral, candidate, opts]);
      return { method: "perceptual_hash", phash_distance: 2, dhash_distance: 3, inliers: 300, inlier_ratio: 0.95, verified: true, reason: "near duplicate" };
    };
    const pkg = { verifyMatch } satisfies MatcherModule;
    const wrapped = matcherVerifyMatch(pkg, { timeoutMs: 8000 });
    const viral = new Uint8Array([1, 2, 3]);
    const candidate = new Uint8Array([4, 5, 6]);
    const answer = await wrapped({ bytes: viral, url: "https://example.org/viral.jpg" }, { bytes: candidate, url: "https://example.org/c.jpg" }, new AbortController().signal);
    expect(answer.verified).toBe(true);
    expect(seen).toEqual([[viral, candidate, { timeoutMs: 8000 }]]);

    const urlOnly = wrapped({ bytes: viral }, { url: "https://example.org/c.jpg" }, new AbortController().signal);
    await expect(urlOnly).rejects.toMatchObject({ name: "ImageInputError", message: "core passes image bytes only, and the candidate image was not downloaded" });
    expect(seen).toHaveLength(1);
  });

  it("a fixture run with the real package wrapper: URL-only candidates are not compared, never fetched", async () => {
    const seen: unknown[] = [];
    const pkg: MatcherModule = {
      verifyMatch: async (_viral, candidate) => {
        seen.push(candidate);
        throw new Error("must not be called");
      },
    };
    const { receipt } = await run({ kind: "x_url", url: VIRAL_URL }, scenarioAdapters({}), "recycled-photo", { verifyMatch: matcherVerifyMatch(pkg) });
    expect(seen).toEqual([]);
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.headwater.reason).toBe("6 earlier candidates were not compared: 6 images could not be loaded");
    for (const c of receipt.copies) {
      expect(c.state).toBe("not_checked");
      expect(c.reason).toBe("Not compared: the image could not be loaded (core passes image bytes only, and the viral image was not downloaded)");
    }
  });
});

describe("candidate images reach the matcher only as bytes downloaded through core's guard", () => {
  let server: Awaited<ReturnType<typeof loopbackServer>>;
  beforeAll(async () => {
    server = await loopbackServer();
  });
  afterAll(() => server.close());

  const upload: TraceInput = {
    kind: "image_upload",
    bytes: new TextEncoder().encode("pretend jpeg bytes for the viral image"),
    mime: "image/jpeg",
    caption: "Flooded highway at night, shark spotted near the exit",
    posted_at: "2026-12-01T00:00:00Z",
  };

  /** A live Desearch whose X search returns one earlier post per media URL; every other endpoint returns nothing. */
  function desearchReturning(mediaUrls: string[]) {
    const tweets = mediaUrls.map((mediaUrl, i) => ({
      id: `19890000000000000${i}`,
      text: "flooded highway shark",
      created_at: `2026-11-30T1${i}:00:00+00:00`,
      url: `https://x.com/example_poster_${i}/status/19890000000000000${i}`,
      user: { id: `u_${i}`, username: `example_poster_${i}`, name: "Example poster", followers_count: 10 },
      media: [{ media_url: mediaUrl, type: "photo" }],
    }));
    const fake = scriptedFetch([(url) => (new URL(url).pathname === "/twitter" ? json(200, tweets) : json(200, []))]);
    return new DesearchAdapter({ mode: "live", apiKey: "dsk_test_key_123456", fetchImpl: fake.impl });
  }

  /** Stands in for the matcher package, whose own loader would fetch any URL it is handed. */
  function fetchingMatcher() {
    const handed: unknown[] = [];
    const pkg: MatcherModule = {
      verifyMatch: async (_viral, candidate) => {
        handed.push(candidate);
        if (typeof candidate === "string") await fetch(candidate);
        return { method: "none", phash_distance: 40, dhash_distance: 40, inliers: 0, inlier_ratio: 0, verified: false, reason: "different image" };
      },
    };
    return { pkg, handed };
  }

  const traceWith = (mediaUrls: string[], extra: Partial<TraceOptions>) => {
    const { pkg, handed } = fetchingMatcher();
    const adapters: TraceAdapters = { ...scenarioAdapters({ chutes: "fresh-photo" }), desearch: desearchReturning(mediaUrls), dataUniverse: null };
    return run(upload, adapters, "fresh-photo", { verifyMatch: matcherVerifyMatch(pkg), ...extra }).then((r) => ({ ...r, handed }));
  };

  const expectNothingFetched = (receipt: Receipt, handed: unknown[], count: number) => {
    expect(server.hits).toEqual([]);
    expect(handed).toEqual([]);
    expect(receipt.copies).toHaveLength(count);
    for (const c of receipt.copies) {
      expect(c.state).toBe("not_checked");
      expect(c.match.method).toBe("not_compared");
      expect(c.reason).toMatch(/^Not compared: the image could not be loaded \(refusing to fetch a private address/);
    }
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.headwater.reason).toBe(`${count} earlier candidates were not compared: ${count} images could not be loaded`);
  };

  it("loopback media URLs from a subnet response, including a name that resolves to loopback, are never fetched", async () => {
    const urls = [
      `http://[::ffff:127.0.0.1]:${server.port}/b`,
      `http://localhost.:${server.port}/`,
      `http://127.0.0.1.nip.io:${server.port}/n`,
    ];
    const resolver = async () => ["127.0.0.1"];
    const { receipt, handed } = await traceWith(urls, { fetchImage: (url, signal) => httpFetchImage(url, signal, { lookup: resolver }) });
    expectNothingFetched(receipt, handed, 3);
  });

  it("a live run downloads through the guard by default", async () => {
    const urls = [`http://[::ffff:127.0.0.1]:${server.port}/b`, `http://localhost.:${server.port}/`];
    const { receipt, handed } = await traceWith(urls, {});
    expectNothingFetched(receipt, handed, 2);
  });

  it("a public candidate is downloaded once and handed over as bytes", async () => {
    const downloaded: string[] = [];
    const fetchImage = async (url: string) => {
      downloaded.push(url);
      return { url, bytes: new Uint8Array([9, 9, 9]), mime: "image/jpeg", sha256: "f".repeat(64) };
    };
    const { receipt, handed } = await traceWith(["https://images.example/a.jpg"], { fetchImage });
    expect(downloaded).toEqual(["https://images.example/a.jpg"]);
    expect(handed).toEqual([new Uint8Array([9, 9, 9])]);
    expect(receipt.copies[0]).toMatchObject({ state: "result", media_url: "https://images.example/a.jpg", match: { verified: false } });
  });
});

describe("a refused image URL is never forwarded to Chutes", () => {
  const refusedFetch = (url: string, signal: AbortSignal) => httpFetchImage(url, signal);
  const seenByChutes = (store: MemoryRawStore) =>
    JSON.stringify([...store.docs.values()].filter((d) => d.subnet === "chutes").map((d) => d.request));

  it("an image link on a private address: describe reads the caption only and the URL appears in no Chutes request", async () => {
    const { receipt, rawStore } = await run(
      { kind: "image_url", url: "http://localhost./private/viral.jpg", caption: "Lightning on the Eiffel Tower tonight", posted_at: "2026-11-20T14:05:00Z" },
      scenarioAdapters({ chutes: "demo-eiffel", desearch: "demo-eiffel", du: "demo-eiffel" }),
      "recycled-photo",
      { fetchImage: refusedFetch },
    );
    expect(seenByChutes(rawStore)).not.toContain("localhost");
    expect(seenByChutes(rawStore)).not.toContain("image_url");
    expect(receipt.notes.join(" ")).toMatch(/not sent to Chutes/);
    // With no picture sent, whatever the model says about one is a guess; its search queries still count.
    expect(receipt.describe).toMatchObject({ state: "result", scene: null, ocr_text: null, query_source: "chutes" });
    expect(receipt.copies.every((c) => c.state === "not_checked")).toBe(true);
    expect(receipt.headwater.state).not.toBe("result");
  });

  it("a timeout from a public host still passes the URL on (only refusals are withheld)", async () => {
    const timeoutFetch = async () => {
      throw new Error("image download from images.example timed out after 15 s");
    };
    const { rawStore } = await run(
      { kind: "image_url", url: "https://images.example/viral.jpg", caption: "Lightning on the Eiffel Tower tonight", posted_at: "2026-11-20T14:05:00Z" },
      scenarioAdapters({ chutes: "demo-eiffel", desearch: "demo-eiffel", du: "demo-eiffel" }),
      "recycled-photo",
      { fetchImage: timeoutFetch },
    );
    expect(seenByChutes(rawStore)).toContain("https://images.example/viral.jpg");
  });
});

describe("the demo images", () => {
  it("fixtureFetchImage maps an invented media URL to real bytes, and refuses an unknown one", async () => {
    const { fixtureFetchImage } = await import("../src/setup.ts");
    const load = fixtureFetchImage();
    const image = await load("https://pbs.twimg.com/media/FIXTURE-eiffel-edit.jpg", new AbortController().signal);
    expect(image.mime).toBe("image/jpeg");
    expect(image.bytes!.byteLength).toBeGreaterThan(50_000);
    expect(image.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(image.note).toBeUndefined();
    const derived = await load("https://pbs.twimg.com/media/FIXTURE-eiffel-scan-a.jpg", new AbortController().signal);
    expect(derived.note).toMatch(/we made/);
    await expect(load("https://pbs.twimg.com/media/unknown.jpg", new AbortController().signal)).rejects.toThrow(/no fixture image/);
  });
});

describe("deadlines: unsent work is skipped, not faked", () => {
  it("a hanging Data Universe: amplifier samples still go out, unsent calls are rows, not fake timeouts", async () => {
    const du = scriptedFetch([hang]);
    const adapters: TraceAdapters = {
      ...scenarioAdapters({}),
      dataUniverse: new DataUniverseAdapter({ mode: "live", apiKey: "mc_test_key_123456", fetchImpl: du.impl, timeoutMs: 60_000 }),
    };
    const { receipt, events } = await run({ kind: "x_url", url: VIRAL_URL }, adapters, "recycled-photo", {
      stepTimeoutsMs: { trace: 150 },
      limits: { dataUniverseConcurrency: 2 },
      fetchImage: null,
    });

    // Two DU requests left and were cut at the trace deadline; they say so.
    expect(du.seen).toHaveLength(2);
    const duCalls = receipt.calls.filter((c) => c.subnet === "data_universe");
    expect(duCalls).toHaveLength(2);
    for (const c of duCalls) {
      expect(c.outcome).toBe("timeout");
      expect(c.error).toMatch(/^stopped after \d+ ms: the trace step deadline \(150 ms\) passed$/);
    }
    // The other two were never sent: no call record, a not_checked row with the reason.
    const duRows = events.filter((e) => e.type === "row_result" && e.row.startsWith("trace.du_"));
    expect(duRows).toHaveLength(4);
    const unsent = duRows.filter((e) => e.type === "row_result" && e.call_ids.length === 0);
    expect(unsent).toHaveLength(2);
    for (const e of unsent) {
      if (e.type !== "row_result") continue;
      expect(e.state).toBe("not_checked");
      expect(e.reason).toBe("Data Universe (SN13) call was not sent: the trace step deadline (150 ms) passed");
    }
    const bySource = Object.fromEntries(receipt.searched.sources.map((s) => [`${s.subnet}/${s.platform}`, s]));
    expect(bySource["data_universe/x"]!.calls + bySource["data_universe/reddit"]!.calls).toBe(2);
    expect(bySource["data_universe/x"]!.not_sent + bySource["data_universe/reddit"]!.not_sent).toBe(2);

    // Amplifiers do not wait on Data Universe: the forward search and every user-posts sample were sent and answered.
    const samples = receipt.calls.filter((c) => c.endpoint === "GET /twitter/user/posts");
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every((c) => c.outcome === "ok")).toBe(true);
    expect(receipt.amplifiers.state).toBe("result");
    expect(receipt.amplifiers.accounts.every((a) => a.recent_posts_sampled !== null)).toBe(true);

    // Desearch still answered every window, so the headwater stands.
    expect(receipt.headwater.state).toBe("result");
    expect(receipt.notes).toContain("Data Universe (SN13) did not answer, so the trace used Desearch (SN22) alone and Reddit was not searched.");
  });

  it("a post under an hour old has no spread to measure, and the row does not mention three days", async () => {
    const postedAt = new Date(FIXED_NOW.getTime() - 30 * 60_000).toISOString();
    const { receipt } = await run({ kind: "text", text: VIRAL_CAPTION, posted_at: postedAt }, scenarioAdapters({}));
    expect(receipt.amplifiers.state).toBe("not_applicable");
    expect(receipt.amplifiers.window).toBeNull();
    expect(receipt.amplifiers.reason).toBe("The viral post is less than an hour old, so there is no spread to measure yet");
    expect(receipt.calls.some((c) => c.endpoint === "GET /twitter/user/posts")).toBe(false);
  });
});

describe("cancelling a trace", () => {
  it("stops sending calls once the caller aborts, and still returns an honest receipt", async () => {
    const ac = new AbortController();
    const events: TraceEvent[] = [];
    const receipt = await traceReceipt(
      { kind: "x_url", url: VIRAL_URL },
      {
        adapters: scenarioAdapters({}),
        verifyMatch: fixtureVerifyMatch("recycled-photo"),
        rawStore: new MemoryRawStore(),
        now: () => FIXED_NOW,
        signal: ac.signal,
        onEvent: (e) => {
          events.push(e);
          if (e.type === "row_result" && e.row === "viral_post") ac.abort();
        },
      },
    );
    expect(() => Receipt.parse(receipt)).not.toThrow();
    // Only the ingest call went out.
    expect(receipt.calls.map((c) => c.endpoint)).toEqual(["GET /twitter/urls"]);
    expect(receipt.viral_post.state).toBe("result");
    expect(receipt.describe.state).toBe("not_checked");
    expect(receipt.describe.reason).toBe("Chutes (SN64) call was not sent: the trace was cancelled by the caller");
    expect(receipt.headwater.state).toBe("not_checked");
    expect(receipt.headwater.reason).toMatch(/^The trace was cancelled before it finished/);
    expect(receipt.amplifiers.state).toBe("not_checked");
    expect(receipt.notes).toContain("The trace was cancelled before it finished; work that did not run is marked not checked.");
    expect(events.at(-1)?.type).toBe("done");
  });
});

describe("Reddit ingest", () => {
  const REDDIT_URL = "https://www.reddit.com/r/example_weather/comments/1q7shrk/breaking_a_shark_is_swimming_down_the_flooded/";

  it("reads the post through Desearch by its bare id, not an encoded URL", async () => {
    const { receipt } = await run({ kind: "reddit_url", url: REDDIT_URL }, scenarioAdapters({}));
    expect(receipt.viral_post).toMatchObject({
      state: "result",
      platform: "reddit",
      subnet: "desearch",
      netuid: 22,
      author: "example_viral_redditor",
      posted_at: "2026-11-20T14:05:00.000Z",
      caption: VIRAL_CAPTION,
      media_url: "https://i.redd.it/FIXTURE-viral-reddit.jpg",
    });
    const ingest = receipt.calls.find((c) => c.call_id === receipt.viral_post.call_id);
    expect(ingest?.endpoint).toBe("GET /desearch/reddit/post/{id}");
    expect(ingest?.request.url).toBe("https://api.desearch.ai/desearch/reddit/post/1q7shrk");
    expect(receipt.headwater.state).toBe("result");
  });

  it("reads a link with no subreddit in it, the form the web app gives redd.it links", async () => {
    const { receipt } = await run({ kind: "reddit_url", url: "https://www.reddit.com/comments/1q7shrk/" }, scenarioAdapters({}));
    expect(receipt.viral_post.state).toBe("result");
    expect(receipt.viral_post.author).toBe("example_viral_redditor");
  });

  it("refuses a Reddit link that is not a post", async () => {
    const { receipt } = await run({ kind: "reddit_url", url: "https://www.reddit.com/r/example_weather/" }, scenarioAdapters({}));
    expect(receipt.viral_post.state).toBe("not_applicable");
    expect(receipt.calls.every((c) => c.mode === "local")).toBe(true);
  });
});
