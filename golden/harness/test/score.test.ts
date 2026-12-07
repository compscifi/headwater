import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { HARNESS_DIR, loadGoldenSet } from "../src/load.js";
import { Receipt } from "../src/receipt.js";
import { runCase } from "../src/run-case.js";
import { deadlineMs, isScoredPositive, type Outcome, scoreCase } from "../src/score.js";
import { type CaseResult, isLiveReceipt, percentile, receiptCost, summarize, toMarkdown } from "../src/summary.js";
import { citationId, containsQuote } from "../src/text.js";
import { createAdapters, fixtureVerifyMatch, MemoryRawStore, traceReceipt } from "@headwater/core";
import {
  asLive,
  constantFakeHeadwater,
  FIXTURE_VIRAL_URL,
  fixtureReceipt,
  makeCase,
  withHeadwater,
  withCopiesShifted,
  withoutHeadwater,
  withUncheckedCopy,
} from "./helpers.js";

const set = loadGoldenSet();
let fixture: Receipt;
let live: Receipt;

beforeAll(async () => {
  fixture = await fixtureReceipt();
  live = asLive(fixture);
});

describe("same-day day-only target", () => {
  it("hits a correct origin posted late on the day the input was posted", () => {
    const c = makeCase({ target_date: "2026-11-20", kind: "exact", input_date: "2026-11-20T14:05:00Z" });
    expect(deadlineMs(c, 7)).toBe(Date.parse("2026-11-20T14:05:00Z"));
    expect(scoreCase(c, withHeadwater(live, { posted_at: "2026-11-20T12:30:00Z" }), 7).outcome).toBe("hit");
    expect(scoreCase(c, withHeadwater(live, { posted_at: "2026-11-20T14:10:00Z" }), 7).outcome).toBe("miss");
  });

  it("keeps the halfway rule when the input is on a later day", () => {
    const c = makeCase({ target_date: "2026-11-20", kind: "exact", input_date: "2026-11-30T00:00:00Z" });
    expect(deadlineMs(c, 30)).toBe(Date.parse("2026-11-25T12:00:00Z"));
  });
});

describe("video media", () => {
  it("is recorded, not scored, even with a verified headwater, and is left out of the hit rate", () => {
    const video = makeCase({}, { media: { type: "video" } } as never);
    expect(isScoredPositive(video)).toBe(false);
    const s = scoreCase(video, withHeadwater(live, { posted_at: "2026-02-04T00:00:00Z" }), 7);
    expect(s.outcome).toBe("recorded");
    expect(s.reason).toMatch(/video/);
    expect(isScoredPositive(makeCase({}))).toBe(true);
    const r: CaseResult = {
      id: "v", split: "tuning", category: "recycled_old_photo", kind: "exact", input_kind: "post_url", media_type: "video", status: "error",
      score: null, latency_ms: 1, receipt_mode: null, timings: null, cost: null, drift: null, error: "timeout", receipt: live,
    };
    expect(summarize([r]).rates?.positives.scored).toBe(0);
  });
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
      const patches = [
        { verified: false },
        { verified: false, method: "none" as const },
        { verified: false, method: "not_compared" as const, not_checked: true },
        { verified: true, method: "text_exact" as const },
      ];
      for (const patch of patches) {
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

  it("sends even a verified copy dated 1800 to review, never to hit", () => {
    const old = withHeadwater(live, { posted_at: "1800-01-01T00:00:00Z", url: "https://example.com/old.jpg" });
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

  it("keeps a hit when an unchecked copy is older, and leaves that copy unscored", () => {
    const r = withUncheckedCopy(withHeadwater(live, { posted_at: "2026-02-04T00:00:00Z" }), "2025-06-01T00:00:00Z");
    const s = scoreCase(c, r, 7);
    expect(s.outcome).toBe("hit");
    expect(s.copies.not_compared).toBe(1);
    expect(s.copies.compared).toBe(r.copies.length - 1);
  });

  it("says on a miss that unchecked copies may hide an earlier one", () => {
    const r = withUncheckedCopy(withHeadwater(live, { posted_at: "2026-04-23T18:25:33Z" }), "2026-02-03T00:00:00Z");
    const s = scoreCase(c, r, 7);
    expect(s.outcome).toBe("miss");
    expect(s.reason).toMatch(/1 earlier candidates were not compared/);
  });

  it("counts rejected copies (method none) as compared, never verified", () => {
    const r = withHeadwater(live, { posted_at: "2026-02-04T00:00:00Z" });
    const rejected = r.copies.filter((cp) => cp.match.method === "none");
    expect(rejected.length).toBeGreaterThan(0);
    const counts = scoreCase(c, r, 7).copies;
    expect(counts.compared).toBe(r.copies.length);
    expect(counts.verified).toBe(r.copies.length - rejected.length);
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

  it("measures halfway from the end of a day-precision target when the input is on a later day (pope)", () => {
    const pope = set.cases.find((gc) => gc.id === "pope-puffer-2023");
    if (!pope) throw new Error("pope case missing");
    expect(new Date(deadlineMs(pope, 7)).toISOString()).toBe("2023-03-25T07:38:45.500Z");
    const lateFriday = withHeadwater(live, { posted_at: "2023-03-24T21:00:00Z" });
    expect(scoreCase(pope, lateFriday, 7).outcome).toBe("hit");
    expect(scoreCase(pope, withHeadwater(live, { posted_at: "2023-03-25T08:00:00Z" }), 7).outcome).toBe("miss");
  });

  it("makes the deadline the input time for a day-precision target with a same-day input (helene)", () => {
    const helene = set.cases.find((gc) => gc.id === "helene-girl-puppy-2024");
    if (!helene) throw new Error("helene case missing");
    const deadline = deadlineMs(helene, 0);
    expect(deadline).toBe(Date.parse(helene.scoring.input_date));
    const justBefore = new Date(Date.parse(helene.scoring.input_date) - 60_000).toISOString();
    expect(scoreCase(helene, withHeadwater(live, { posted_at: justBefore }), 7).outcome).toBe("hit");
    const atInput = helene.scoring.input_date;
    expect(scoreCase(helene, withHeadwater(live, { posted_at: atInput }), 7).outcome).toBe("miss");
  });
});

describe("nothing_earlier", () => {
  const neg = makeCase({ kind: "nothing_earlier", target_date: "2026-12-06T23:46:15Z", input_date: "2026-12-06T23:46:15Z" });
  const malibu = set.cases.find((gc) => gc.id === "malibu-1965-ai-2026");
  const YEAR_MS = 365 * 86_400_000;
  /** Every fixture copy (all confirmed but one) moved a year after the input: later mirrors only. */
  const mirrorsOnly = () => withCopiesShifted(live, YEAR_MS);

  it("passes on none_found with nothing earlier", () => {
    const s = scoreCase(neg, withoutHeadwater(mirrorsOnly(), "none_found", "No earlier copy found"), 7);
    expect(s.outcome).toBe("pass");
    expect(s.reason).toMatch(/only later copies found/);
  });

  it("passes when the only confirmed matches are later mirrors, even as a result headwater", () => {
    const r = mirrorsOnly();
    expect(r.headwater.state).toBe("result");
    expect(r.copies.every((cp) => Date.parse(cp.posted_at) > Date.parse(neg.scoring.input_date))).toBe(true);
    const s = scoreCase(neg, r, 7);
    expect(s.outcome).toBe("pass");
    expect(s.reason).toMatch(/only later copies found \(\d+ confirmed/);
    expect(s.copies.verified).toBeGreaterThan(0);
  });

  it("fails a none_found receipt that lists a confirmed copy older than the input", () => {
    const r = withoutHeadwater(live, "none_found", "No earlier copy found");
    expect(r.copies.some((cp) => cp.match.verified && Date.parse(cp.posted_at) < Date.parse(neg.scoring.input_date))).toBe(true);
    const s = scoreCase(neg, r, 7);
    expect(s.outcome).toBe("fail");
    expect(s.reason).toMatch(/^confirmed copy dated 2026-02-02T18:20:00.000Z, before the input/);
  });

  it("fails when a confirmed earlier copy is reported as the headwater", () => {
    expect(scoreCase(neg, withHeadwater(live, { posted_at: "2026-12-01T00:00:00Z" }), 7).outcome).toBe("fail");
  });

  it("fails a headwater row naming an earlier copy the matcher did not confirm", () => {
    const s = scoreCase(neg, constantFakeHeadwater(mirrorsOnly()), 7);
    expect(s.outcome).toBe("fail");
    expect(s.reason).toMatch(/did not confirm/);
  });

  it("is inconclusive when the headwater was not checked", () => {
    const s = scoreCase(neg, withoutHeadwater(mirrorsOnly(), "not_checked", "matcher unavailable"), 7);
    expect(s.outcome).toBe("inconclusive");
    expect(s.reason).toMatch(/not_checked: matcher unavailable/);
  });

  it("is inconclusive when a copy dated before the input was not compared", () => {
    const r = withUncheckedCopy(withoutHeadwater(mirrorsOnly(), "none_found", "No earlier copy found"), "2026-12-01T00:00:00Z");
    const s = scoreCase(neg, r, 7);
    expect(s.outcome).toBe("inconclusive");
    expect(s.reason).toMatch(/1 earlier candidates were not compared/);
  });

  it("passes when the only uncompared copy is later than the input", () => {
    const r = withUncheckedCopy(withoutHeadwater(mirrorsOnly(), "none_found", "No earlier copy found"), "2026-12-08T00:00:00Z");
    expect(scoreCase(neg, r, 7).outcome).toBe("pass");
  });

  it("sends a malibu copy found between the Facebook origin and the input to review", () => {
    if (!malibu) throw new Error("malibu case missing");
    const later = withCopiesShifted(live, YEAR_MS);
    const between = withHeadwater(later, { posted_at: "2026-09-30T12:00:00Z" });
    expect(scoreCase(malibu, between, 7).outcome).toBe("review");
    expect(scoreCase(malibu, withHeadwater(later, { posted_at: "2026-09-29T12:00:00Z" }), 7).outcome).toBe("fail");
    expect(scoreCase(malibu, withoutHeadwater(later, "none_found", "No earlier copy found"), 7).outcome).toBe("pass");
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
    const r = await runCase(c, () => new Promise(() => undefined), 7, 20, 20);
    expect(r.status).toBe("error");
    expect(r.error).toMatch(/^timeout: .*did not stop on its signal/);
    expect(r.receipt).toBeNull();
  });

  it("keeps the process alive until the backstop fires, even when the trace has no pending I/O", () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-hang-"));
    const script = join(dir, "hang.mts");
    const runCaseUrl = pathToFileURL(resolve(HARNESS_DIR, "src/run-case.ts")).href;
    writeFileSync(
      script,
      `import { runCase } from ${JSON.stringify(runCaseUrl)};
const c = { id: "hang", category: "recycled_old_photo", media: { type: "image" }, trace_input: { kind: "image_url", url: "https://a.example/1.jpg" }, scoring: { kind: "exact" } };
const r = await runCase(c as never, () => new Promise(() => undefined), 7, 20, 20);
console.log(JSON.stringify({ status: r.status, error: r.error }));
`,
    );
    const out = execFileSync(resolve(HARNESS_DIR, "node_modules/.bin/tsx"), [script], { encoding: "utf8", timeout: 20_000 });
    expect(JSON.parse(out)).toEqual({ status: "error", error: expect.stringMatching(/did not stop on its signal/) });
  });

  it("hands the timeout to the trace as a signal, and keeps the partial receipt core returns", async () => {
    const r = await runCase(
      c,
      (_input, { signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(live), { once: true })),
      7,
      20,
      5_000,
    );
    expect(r.status).toBe("error");
    expect(r.score).toBeNull();
    expect(r.error).toMatch(/^timeout: the 20 ms case limit passed and core cancelled the trace/);
    expect(r.receipt?.receipt_id).toBe(live.receipt_id);
    expect(r.cost?.reported_usd).toBeGreaterThan(0);
    expect(r.latency_ms).toBeLessThan(5_000);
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
    expect(fixture.cost).toMatchObject({ reported_usd: 0, estimated_usd: 0 });
    expect(fixture.cost.fixture_usd).toBeGreaterThan(0);
    expect(fixture.calls.every((call) => call.cost_source === "fixture" || call.cost_source === null)).toBe(true);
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
    expect(cost.reported_usd).toBeCloseTo(live.cost.reported_usd, 6);
  });

  it("counts only header and body costs as reported, never a fixture-sourced cost on a live call", () => {
    const tampered = Receipt.parse({
      ...live,
      calls: live.calls.map((call, i) => (i === 0 ? { ...call, cost_source: "fixture" as const, cost_usd: 5 } : call)),
    });
    expect(receiptCost(tampered).reported_usd).toBeLessThan(5);
    expect(receiptCost(tampered).estimated_usd).toBeCloseTo(receiptCost(live).estimated_usd, 6);
  });
});

describe("summary", () => {
  const scored = (id: string, outcome: Outcome, receipt: Receipt | null, extra: Partial<CaseResult> = {}): CaseResult => ({
    id,
    split: "tuning",
    category: "recycled_old_photo",
    kind: "exact",
    input_kind: "post_url",
    media_type: "image",
    status: "done",
    score: {
      outcome,
      reason: "",
      headwater_state: "result",
      found: null,
      gap_days: 0,
      gap_from_input_days: 1,
      deadline_at: null,
      not_covered_named: null,
      reviewed: false,
      copies: { compared: 0, not_compared: 0, verified: 0 },
    },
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
    expect(s.rates?.positives).toEqual({ scored: 2, hits: 1, misses: 0, errors: 1, hit_rate: 0.5, ci_low: 0.095, ci_high: 0.905 });
    expect(s.review.map((r) => r.id)).toEqual(["c"]);
    expect(s.rates?.by_category.recycled_old_photo).toEqual({ scored: 2, hits: 1, hit_rate: 0.5, ci_low: 0.095, ci_high: 0.905 });
    expect(s.latency_ms.p95).toBe(2000);
  });

  it("labels a run with any fixture receipt a rehearsal and computes no rate at all", () => {
    const s = summarize([scored("a", "hit", live), scored("b", "miss", fixture)]);
    expect(s.label).toBe("rehearsal");
    expect(s.rates).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(/hit_rate|pass_rate/);
    expect(s.not_live).toEqual([{ id: "b", mode: "fixture", fixture: true }]);
  });

  it("prints no percentage and no n/m rate line for a rehearsal", () => {
    const negative: CaseResult = { ...scored("n", "hit", fixture), kind: "nothing_earlier" };
    negative.score = negative.score && { ...negative.score, outcome: "pass" };
    const results = [scored("a", "hit", live), scored("b", "miss", fixture), negative];
    const md = toMarkdown("run1", 7, results, summarize(results));
    expect(md).toMatch(/TP \/ FN \/ FP: not computed \(rehearsal\)/);
    expect(md).not.toContain("%");
    expect(md).not.toMatch(/\b\d+\s*\/\s*\d+\b/);
    expect(md).toMatch(/\| a \| tuning \| exact \| hit \|/);
  });

  it("prints the hit rate for a live run", () => {
    const results = [scored("a", "hit", live), scored("b", "miss", live)];
    expect(toMarkdown("run1", 7, results, summarize(results))).toMatch(/Recall: 1\/2 = 50\.0% \(95% CI 9\.5% to 90\.5%\); 1 of 1 hit unreviewed/);
  });

  it("never counts a local-mode receipt (no subnet call) toward a headline rate", async () => {
    const controller = new AbortController();
    controller.abort();
    const local = await traceReceipt(
      { kind: "x_url", url: FIXTURE_VIRAL_URL },
      {
        adapters: createAdapters({ mode: "fixture", scenario: "recycled-photo" }),
        verifyMatch: fixtureVerifyMatch("recycled-photo"),
        rawStore: new MemoryRawStore(),
        signal: controller.signal,
      },
    );
    expect(local.mode).toBe("local");
    expect(isLiveReceipt(local)).toBe(false);
    const s = summarize([scored("a", "hit", live), scored("b", "miss", local)]);
    expect(s.label).toBe("rehearsal");
    expect(s.rates).toBeNull();
    expect(s.not_live).toEqual([{ id: "b", mode: "local", fixture: false }]);
  });

  it("treats a receipt labelled live that still carries a replayed call as not live", () => {
    const leaky = Receipt.parse({ ...live, calls: live.calls.map((call, i) => (i === 0 ? { ...call, fixture_kind: "recorded" as const } : call)) });
    expect(isLiveReceipt(live)).toBe(true);
    expect(isLiveReceipt(leaky)).toBe(false);
    expect(isLiveReceipt(Receipt.parse({ ...live, fixture: true }))).toBe(false);
    expect(isLiveReceipt(Receipt.parse({ ...live, calls: [] }))).toBe(false);
    expect(summarize([scored("a", "hit", leaky)]).label).toBe("rehearsal");
  });

  it("totals copies across receipts, keeping not-compared ones apart", () => {
    const r = withUncheckedCopy(live, "2026-01-01T00:00:00Z");
    const s = summarize([scored("a", "hit", r), scored("b", "hit", live)]);
    expect(s.copies.not_compared).toBe(1);
    expect(s.copies.compared).toBe(2 * live.copies.length);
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
