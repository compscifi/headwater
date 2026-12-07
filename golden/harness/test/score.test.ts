import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenSet } from "../src/load.js";
import type { Receipt } from "../src/receipt.js";
import { runCase } from "../src/run-case.js";
import { deadlineMs, isScoredPositive, scoreCase } from "../src/score.js";
import { type CaseResult, percentile, receiptCost, summarize } from "../src/summary.js";
import { citationId, containsQuote } from "../src/text.js";
import { asLive, constantFakeHeadwater, fixtureReceipt, makeCase, withHeadwater, withoutHeadwater } from "./helpers.js";

const set = loadGoldenSet();
let fixture: Receipt;
let live: Receipt;

beforeAll(async () => {
  fixture = await fixtureReceipt();
  live = asLive(fixture);
});

describe("hit rule", () => {
  const c = makeCase({});

  it("hits on a verified copy within tolerance and reports both gaps", () => {
    const s = scoreCase(c, withHeadwater(live, { posted_at: "2026-02-04T00:00:00Z" }), 7);
    expect(s.outcome).toBe("hit");
    expect(s.gap_days).toBe(3);
    expect(s.gap_from_input_days).toBeCloseTo(289.59, 1);
    expect(s.found?.verified).toBe(true);
  });

  it("misses a verified copy outside the tolerance", () => {
    expect(scoreCase(c, withHeadwater(live, { posted_at: "2026-04-23T18:25:33Z" }), 7).outcome).toBe("miss");
  });

  it("never hits on an unverified headwater, at any date", () => {
    for (const posted_at of ["2026-02-01T12:00:00Z", "2026-02-03T00:00:00Z", "2001-01-01T00:00:00Z"]) {
      for (const patch of [{ verified: false }, { verified: false, method: "unavailable" as const }]) {
        const s = scoreCase(c, withHeadwater(live, { posted_at, ...patch }), 7);
        expect(s.outcome, posted_at).toBe("miss");
        expect(s.reason).toMatch(/unverified headwater/);
      }
    }
  });

  it("scores the critic's constant fake-URL trace 0 hits across the real golden set", () => {
    const fake = constantFakeHeadwater(live);
    const outcomes = set.cases.map((gc) => scoreCase(gc, fake, 7).outcome);
    expect(outcomes.filter((o) => o === "hit")).toHaveLength(0);
    expect(outcomes.filter((o) => o === "pass")).toHaveLength(0);
  });

  it("sends even a verified copy dated 2001 to review, never to hit", () => {
    const old = withHeadwater(live, { posted_at: "2001-01-01T00:00:00Z", url: "https://example.com/old.jpg" });
    const outcomes = set.cases.filter(isScoredPositive).map((gc) => scoreCase(gc, old, 7).outcome);
    expect(outcomes.every((o) => o === "review")).toBe(true);
  });

  it("puts a verified copy older than the known earliest in review", () => {
    const s = scoreCase(c, withHeadwater(live, { posted_at: "2026-01-01T00:00:00Z" }), 7);
    expect(s.outcome).toBe("review");
    expect(s.gap_days).toBeLessThan(0);
  });

  it("counts an older copy as a hit once a human lists it in confirmed_older_copies", () => {
    const url = "https://x.com/someone/status/1880000000000000000";
    const confirmed = makeCase({ confirmed_older_copies: [url] });
    expect(scoreCase(confirmed, withHeadwater(live, { posted_at: "2026-01-01T00:00:00Z", url }), 7).outcome).toBe("hit");
  });

  it("misses when nothing was found or the headwater was not checked", () => {
    expect(scoreCase(c, withoutHeadwater(live, "none_found", "No earlier copy found"), 7).outcome).toBe("miss");
    const notChecked = scoreCase(c, withoutHeadwater(live, "not_checked", "matcher unavailable"), 7);
    expect(notChecked.outcome).toBe("miss");
    expect(notChecked.reason).toMatch(/not_checked/);
  });

  it("ignores a headwater that is not older than the input", () => {
    expect(scoreCase(c, withHeadwater(live, { posted_at: "2026-11-20T14:05:00Z" }), 7).outcome).toBe("miss");
  });

  it("treats a day-precision target as the whole day", () => {
    const day = makeCase({ target_date: "2026-02-01", kind: "exact" });
    expect(scoreCase(day, withHeadwater(live, { posted_at: "2026-02-01T23:00:00Z" }), 0).outcome).toBe("hit");
  });

  it("records text-input cases without scoring them", () => {
    const text = makeCase({ kind: "exact" }, { trace_input: { kind: "text", text: "a caption" } });
    expect(scoreCase(text, withHeadwater(live, { posted_at: "2026-02-02T00:00:00Z" }), 7).outcome).toBe("recorded");
  });

  it("records origin-unknown cases without scoring them", () => {
    const unknown = makeCase({ kind: "origin_unknown" });
    expect(scoreCase(unknown, withHeadwater(live, { posted_at: "2026-03-01T00:00:00Z" }), 7).outcome).toBe("recorded");
  });
});

describe("tolerance", () => {
  it("caps the deadline at the global window", () => {
    expect(new Date(deadlineMs(makeCase({}), 7)).toISOString()).toBe("2026-02-08T00:00:00.000Z");
  });

  it("caps the deadline halfway to the input", () => {
    const tight = makeCase({ target_date: "2026-05-16T00:00:00Z", input_date: "2026-05-17T00:00:00Z" });
    expect(new Date(deadlineMs(tight, 7)).toISOString()).toBe("2026-05-16T12:00:00.000Z");
  });

  it("keeps a day-precision target's deadline before a same-day input (helene)", () => {
    const helene = set.cases.find((gc) => gc.id === "helene-girl-puppy-2024");
    if (!helene) throw new Error("helene case missing");
    const deadline = deadlineMs(helene, 0);
    expect(deadline).toBeLessThan(Date.parse(helene.scoring.input_date));
    const justBefore = new Date(Date.parse(helene.scoring.input_date) - 60_000).toISOString();
    expect(scoreCase(helene, withHeadwater(live, { posted_at: justBefore }), 7).outcome).toBe("miss");
  });
});

describe("nothing_earlier", () => {
  const neg = makeCase({ kind: "nothing_earlier", target_date: "2026-12-06T23:46:15Z", input_date: "2026-12-06T23:46:15Z" });
  const malibu = set.cases.find((gc) => gc.id === "malibu-1965-ai-2026");

  it("passes only on none_found", () => {
    expect(scoreCase(neg, withoutHeadwater(live, "none_found", "No earlier copy found"), 7).outcome).toBe("pass");
    expect(scoreCase(neg, withoutHeadwater(live, "not_checked", "matcher unavailable"), 7).outcome).toBe("inconclusive");
  });

  it("fails when an earlier copy is reported, verified or not", () => {
    expect(scoreCase(neg, withHeadwater(live, { posted_at: "2026-12-01T00:00:00Z" }), 7).outcome).toBe("fail");
    expect(scoreCase(neg, constantFakeHeadwater(live), 7).outcome).toBe("fail");
  });

  it("sends a malibu copy found between the Facebook origin and the input to review", () => {
    if (!malibu) throw new Error("malibu case missing");
    const between = withHeadwater(live, { posted_at: "2026-09-30T12:00:00Z" });
    expect(scoreCase(malibu, between, 7).outcome).toBe("review");
    expect(scoreCase(malibu, withHeadwater(live, { posted_at: "2026-09-29T12:00:00Z" }), 7).outcome).toBe("fail");
  });

  it("checks that the uncovered origin platform is named in not_covered", () => {
    if (!malibu) throw new Error("malibu case missing");
    const s = scoreCase(malibu, withoutHeadwater(live, "none_found", "No earlier copy found"), 7);
    expect(s.not_covered_named).toBe(true);
    const hegseth = set.cases.find((gc) => gc.id === "hegseth-oval-office-ai-2026");
    if (!hegseth) throw new Error("hegseth case missing");
    expect(scoreCase(hegseth, live, 7).not_covered_named).toBe(false);
    expect(scoreCase(makeCase({}), live, 7).not_covered_named).toBeNull();
  });
});

describe("runCase", () => {
  const c = makeCase({});

  it("passes only the trace input to the pipeline", async () => {
    const seen: unknown[] = [];
    await runCase(c, async (input) => {
      seen.push(input);
      return live;
    }, 7, 5_000);
    expect(seen).toEqual([c.trace_input]);
  });

  it("records an invalid receipt as an error, never as nothing found", async () => {
    const r = await runCase(c, async () => ({ headwater: null }), 7, 5_000);
    expect(r.status).toBe("error");
    expect(r.score).toBeNull();
    expect(r.error).toMatch(/^invalid receipt/);
  });

  it("records a trace that outlives the timeout as an error", async () => {
    const r = await runCase(c, () => new Promise(() => undefined), 7, 20);
    expect(r.status).toBe("error");
    expect(r.error).toMatch(/timeout/);
  });

  it("runs a real core receipt end to end and keeps timings, drift and mode", async () => {
    const r = await runCase(c, async () => fixture, 7, 5_000);
    expect(r.status).toBe("done");
    expect(r.receipt_mode).toBe("fixture");
    expect(r.score?.outcome).toBe("hit");
    expect(r.drift?.label).toBe("context_removed");
    expect(r.timings?.steps.length).toBeGreaterThan(0);
  });
});

describe("cost", () => {
  it("never counts a fixture call's replayed cost header as reported", () => {
    expect(fixture.cost.reported_usd).toBeGreaterThan(0);
    expect(receiptCost(fixture)).toEqual({ reported_usd: 0, estimated_usd: 0, unpriced_calls: 0, live_calls: 0 });
  });

  it("keeps header and body costs apart from list-price estimates on live calls", () => {
    const cost = receiptCost(live);
    const headerTotal = live.calls
      .filter((call) => call.cost_source === "x_desearch_cost_usd_header")
      .reduce((n, call) => n + (call.cost_usd ?? 0), 0);
    expect(cost.reported_usd).toBeCloseTo(headerTotal, 6);
    expect(cost.estimated_usd).toBeGreaterThan(0);
    expect(cost.live_calls).toBe(live.calls.length);
  });
});

describe("summary", () => {
  const scored = (id: string, outcome: "hit" | "miss" | "review", receipt: Receipt | null, extra: Partial<CaseResult> = {}): CaseResult => ({
    id,
    category: "recycled_old_photo",
    kind: "exact",
    input_kind: "post_url",
    status: "done",
    score: { outcome, reason: "", headwater_state: "result", found: null, gap_days: 0, gap_from_input_days: 1, deadline_at: null, not_covered_named: null },
    latency_ms: 1000,
    receipt_mode: receipt?.mode ?? null,
    timings: receipt?.timings ?? null,
    cost: receipt ? receiptCost(receipt) : null,
    drift: null,
    error: null,
    receipt,
    ...extra,
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBeNull();
  });

  it("publishes a hit rate only when every receipt is live, and counts errors as misses", () => {
    const error: CaseResult = { ...scored("b", "miss", null), status: "error", score: null, error: "timeout", latency_ms: 2000 };
    const s = summarize([scored("a", "hit", live), error, scored("c", "review", live)]);
    expect(s.label).toBe("live");
    expect(s.positives).toMatchObject({ scored: 2, hits: 1, errors: 1, hit_rate: 0.5, rehearsal_hit_rate: null });
    expect(s.review.map((r) => r.id)).toEqual(["c"]);
    expect(s.by_category.recycled_old_photo).toMatchObject({ scored: 2, hits: 1, hit_rate: 0.5 });
    expect(s.latency_ms.p95).toBe(2000);
  });

  it("labels a run with any fixture receipt a rehearsal and withholds the hit rate", () => {
    const s = summarize([scored("a", "hit", live), scored("b", "hit", fixture)]);
    expect(s.label).toBe("rehearsal");
    expect(s.positives.hit_rate).toBeNull();
    expect(s.positives.rehearsal_hit_rate).toBe(1);
    expect(s.by_kind.exact?.hit_rate).toBeNull();
  });
});

describe("containsQuote", () => {
  it("survives link markup spacing and curly quotes", () => {
    const page = "posted on X , includes the watermark for ‘Grok’ in the ( archived ) corner";
    expect(containsQuote(page, "posted on X, includes the watermark for 'Grok' in the (archived) corner")).toBe(true);
    expect(containsQuote(page, "posted on Facebook")).toBe(false);
  });
});

describe("citationId", () => {
  it("extracts the ID a fact-check page links to", () => {
    expect(citationId("https://x.com/a/status/1844019698184409457")).toBe("1844019698184409457");
    expect(citationId("https://www.reddit.com/r/midjourney/comments/120vhdc/the_pope_drip/")).toBe("120vhdc");
    expect(citationId("https://www.reddit.com/gallery/120vhdc")).toBe("120vhdc");
    expect(citationId("https://web.archive.org/web/20230322144836/https://twitter.com/a/status/1")).toBe("20230322144836");
    expect(citationId("https://www.facebook.com/photo/?fbid=664440889910303&set=a.1")).toBe("664440889910303");
    expect(citationId("https://archive.is/0AIMO")).toBe("0AIMO");
    expect(citationId("https://patriots.win/p/1995Lhqq97/-/c")).toBe("1995Lhqq97");
  });
});
