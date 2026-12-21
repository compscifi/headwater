import { afterAll, describe, expect, it } from "vitest";

import { createAdapters, Receipt as CoreReceipt, type Receipt } from "@headwater/core";

import type { TraceEvent } from "@/lib/trace-events";
import { parseCandidate } from "@/lib/live-line";

import { buildList, buildModel, buildSearches, reachableCallIds, sampleBannerText } from "@/lib/receipt-list";
import { foldEvents } from "@/lib/receipt-view";

import { sharedMatcherPool } from "./matcher";
import { buildChips } from "@/data/chips";
import { planTrace } from "./plan";
import { RawCache } from "./raw-cache";
import { produceTrace, nullUnreturnedViralUrl } from "./trace-producer";

async function collect(chip: string, deps: Parameters<typeof produceTrace>[2] = {}) {
  const plan = await planTrace({ kind: "chip", id: chip }, {});
  if (plan.kind !== "run") throw new Error("expected a runnable plan");
  const events: TraceEvent[] = [];
  const cache = new RawCache();
  for await (const event of produceTrace(plan, new AbortController().signal, { rawCache: cache, env: {}, ...deps })) events.push(event);
  const done = events.find((e) => e.type === "done");
  return { events, cache, receipt: done?.type === "done" ? (done.receipt as Receipt) : undefined };
}

afterAll(async () => {
  await (await sharedMatcherPool().catch(() => null))?.close();
});

describe("the demo trace runs the real pipeline and the real matcher on sample subnet data", () => {
  it("demo-eiffel: the earliest confirmed copy is the 1902 original, and the hard negative is rejected", async () => {
    const { events, cache, receipt } = await collect("demo-eiffel");
    expect(receipt).toBeDefined();
    const r = receipt!;
    expect(events[0]).toMatchObject({ type: "receipt_started", source: "sample" });
    expect(r.fixture).toBe(true);
    expect(r.fixture_kinds).toEqual(["hand_written"]);

    expect(r.headwater).toMatchObject({ state: "result", author: "example_archive", posted_at: "2026-02-02T18:20:00.000Z" });
    const byAuthor = new Map(r.copies.map((c) => [c.author, c.match]));
    expect(byAuthor.get("example_archive")).toMatchObject({ method: "perceptual_hash", verified: true });
    expect(byAuthor.get("example_newsdesk")).toMatchObject({ method: "orb_ransac", verified: true });
    expect(byAuthor.get("example_lighthouse")).toMatchObject({ method: "none", verified: false });

    // Every result row links a call whose raw document is stored and was carried in the stream.
    const streamed = new Map(
      events.flatMap((e) => (e.type === "call_recorded" && e.raw !== undefined ? [[e.callId, e.raw] as const] : [])),
    );
    for (const row of [r.viral_post, r.describe, ...r.copies, r.headwater, r.drift, r.amplifiers]) {
      if (row.state !== "result") continue;
      expect(row.raw_response_url).toMatch(/^\/api\/raw\/rcpt_[a-z0-9_]+\/c\d+_/);
      expect(streamed.has(row.call_id!)).toBe(true);
      expect(cache.get(r.receipt_id, row.call_id!)).not.toBeNull();
    }
    expect(JSON.stringify([...streamed.values()])).toMatch(/hand-written/);

    // The three re-uploads are three different files, so the matcher returns three different results.
    const scores = r.copies.filter((c) => c.match.method === "orb_ransac").map((c) => c.match.inliers);
    expect(scores.length).toBeGreaterThanOrEqual(3);
    expect(new Set(scores).size).toBe(scores.length);
  }, 60_000);

  it("the sample banner states only what the receipt shows", async () => {
    const eiffel = (await collect("demo-eiffel")).receipt!;
    const text = sampleBannerText(eiffel)!;
    expect(text).toContain("ran for real");
    expect(text).toContain("Three copies below are marked as made by us");
    const derived = eiffel.copies.filter((c) => c.image_note);
    expect(derived).toHaveLength(3);
    expect(buildList(eiffel).filter((r) => r.imageNote)).toHaveLength(3);
    expect(eiffel.copies.filter((c) => !c.image_note && c.match.verified).length).toBeGreaterThan(0);

    const fresh = (await collect("demo-fresh")).receipt!;
    const freshText = sampleBannerText(fresh)!;
    expect(freshText).not.toContain("matched images");
    expect(freshText).not.toContain("ran for real");
    expect(freshText).not.toContain("made by us");
    expect(freshText).toContain("no image was compared");
    expect(buildList(fresh).filter((r) => r.imageNote)).toHaveLength(0);
  }, 60_000);

  it.each(["demo-eiffel", "demo-fresh"])("%s: every recorded call can be opened from the rendered receipt", async (chip) => {
    const { events, receipt } = await collect(chip);
    const recorded = events.flatMap((e) => (e.type === "call_recorded" ? [e.callId] : []));
    expect(recorded.length).toBeGreaterThan(0);
    const view = foldEvents(events);
    const reachable = reachableCallIds(buildModel(receipt!, view.raws));
    expect(recorded.filter((id) => !reachable.has(id))).toEqual([]);
    expect(receipt!.calls.map((c) => c.call_id).filter((id) => !reachable.has(id))).toEqual([]);
  }, 60_000);

  it.each(["demo-eiffel", "demo-fresh"])("%s: every query named in Searched was sent in at least one search call", async (chip) => {
    const { events, receipt } = await collect(chip);
    const view = foldEvents(events);
    const sentQueries = new Set(buildSearches(receipt!, view.raws).map((s) => s.query));
    expect(receipt!.searched.queries_sent.length).toBeGreaterThan(0);
    for (const q of receipt!.searched.queries_sent) expect(sentQueries.has(q)).toBe(true);
  }, 60_000);

  it("demo-fresh: nothing upstream, and the receipt says what was searched", async () => {
    const { receipt } = await collect("demo-fresh");
    expect(receipt?.headwater.state).toBe("none_found");
    expect(receipt?.searched.not_covered).toEqual(["Facebook", "Instagram", "TikTok", "Telegram"]);
    expect(receipt?.copies).toEqual([]);
  }, 60_000);
});

describe("cancelling", () => {
  it("stops when the client goes away and still ends the stream", async () => {
    const plan = await planTrace({ kind: "chip", id: "demo-eiffel" }, {});
    if (plan.kind !== "run") throw new Error("expected a runnable plan");
    const abort = new AbortController();
    abort.abort();
    const events: TraceEvent[] = [];
    for await (const event of produceTrace(plan, abort.signal, { rawCache: new RawCache(), env: {} })) events.push(event);
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.receipt?.copies.every((c) => c.state === "not_checked")).toBe(true);
  }, 30_000);
});

describe("copy candidates in the stream", () => {
  it("row_started data for each copy row reaches the stream unchanged, parses with the page's own parser, and its call is already recorded", async () => {
    const { events, receipt } = await collect("demo-eiffel");
    const starts = events.filter((e) => e.type === "row_started" && e.rowId.startsWith("copy."));
    expect(starts.length).toBe(receipt!.copies.length);
    for (const e of starts) {
      if (e.type !== "row_started") continue;
      const copy = receipt!.copies.find((c) => `copy.${c.copy_id}` === e.rowId)!;
      const candidate = {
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
      };
      expect(e.data).toEqual(candidate);
      const { netuid: _netuid, ...parsed } = candidate;
      expect(parseCandidate(e.data)).toEqual(parsed);
      // The raw link can show from the moment the stop appears: its call reached the browser first.
      const recorded = events.findIndex((x) => x.type === "call_recorded" && x.callId === copy.call_id);
      expect(recorded).toBeGreaterThanOrEqual(0);
      expect(recorded).toBeLessThan(events.indexOf(e));
    }
    expect(parseCandidate(undefined)).toBeNull();
    expect(parseCandidate({ platform: "x" })).toBeNull();
  }, 30_000);

  it("receipt_started says how the sample's fixtures were made, matching the finished receipt", async () => {
    for (const scenario of ["demo-eiffel", "demo-fresh"]) {
      const { events, receipt } = await collect(scenario);
      const started = events.find((e) => e.type === "receipt_started");
      expect(started?.type === "receipt_started" && started.fixtureKinds).toEqual(receipt!.fixture_kinds);
    }
  }, 30_000);

  it("passes a plan's note on why this trace runs to the first event, and sends none without one", async () => {
    const plan = await planTrace({ kind: "chip", id: "demo-fresh" }, {});
    if (plan.kind !== "run") throw new Error("expected a runnable plan");
    const first = async (p: typeof plan) => {
      const abort = new AbortController();
      const events: TraceEvent[] = [];
      for await (const event of produceTrace(p, abort.signal, { rawCache: new RawCache(), env: {} })) {
        events.push(event);
        abort.abort();
      }
      return events[0];
    };
    const noted = { ...plan, note: "Your picture matched this example's image, so this is its offline trace." };
    expect(await first(noted)).toMatchObject({ type: "receipt_started", note: noted.note });
    expect(await first(plan)).not.toHaveProperty("note");
  }, 30_000);
});

describe("a live trace started from a chip", () => {
  const [chip] = buildChips([], {
    chips: [{ id: "c1", label: "C1", display_label: "X post, Mar 2023", link: "https://x.com/someone/status/1", provisional: false }],
  });
  const keys = { DESEARCH_API_KEY: "a", MACROCOSMOS_API_KEY: "b", CHUTES_API_KEY: "c" };
  const emptyAnswer = async () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } });

  it("sends core's receipt unchanged, with the link only in the call records", async () => {
    const plan = await planTrace({ kind: "chip", id: "c1" }, keys, { lookup: () => chip });
    if (plan.kind !== "run") throw new Error("expected a runnable plan");
    const adapters = createAdapters({ mode: "live", env: keys, shared: { fetchImpl: emptyAnswer as typeof fetch, maxRetries: 0 } });
    const events: TraceEvent[] = [];
    for await (const e of produceTrace(plan, new AbortController().signal, { rawCache: new RawCache(), env: keys, adapters })) events.push(e);

    expect(events[0]).toMatchObject({ type: "receipt_started", source: "live", inputLabel: "X post, Mar 2023" });
    const done = events.find((e) => e.type === "done");
    if (done?.type !== "done") throw new Error("expected done");
    const parsed = CoreReceipt.safeParse(done.receipt);
    expect(parsed.success).toBe(true);
    const receipt = done.receipt as Receipt;
    expect(receipt.input).toEqual({ kind: "x_url", url: "https://x.com/someone/status/1" });
    expect(receipt.viral_post.state).not.toBe("result");
    expect(receipt.viral_post.url).toBeNull();
    expect(receipt.calls.length).toBeGreaterThan(0);

    const handle = "someone";
    const progress = events.filter((e) => e.type === "row_started" || e.type === "row_result");
    expect(JSON.stringify(progress)).not.toContain(handle);
    const { calls, input, ...rows } = receipt;
    void input;
    expect(JSON.stringify(rows)).not.toContain(handle);
    expect(JSON.stringify(calls)).toContain(handle);
    expect(JSON.stringify(events.filter((e) => e.type === "call_recorded"))).toContain(handle);
  }, 30_000);

  it("keeps a viral row that a subnet returned", async () => {
    const base = { viral_post: { state: "result", url: "https://x.com/b/status/2" } } as unknown as Receipt;
    expect(nullUnreturnedViralUrl(base).viral_post.url).toBe("https://x.com/b/status/2");
    const plan = await planTrace({ kind: "link", linkKind: "x_post", url: "https://x.com/a/status/1" }, keys);
    expect(plan.kind === "run" && plan.inputLabel).toBeFalsy();
  });
});
