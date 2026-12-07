import { describe, expect, it } from "vitest";
import type { Receipt, ReceiptCopy } from "../src/receipt.js";
import type { GoldenCase } from "../src/schema.js";
import { scoreCase, toleranceDays } from "../src/score.js";
import { type CaseResult, percentile, receiptCost, summarize } from "../src/summary.js";
import { containsQuote } from "../src/text.js";

function makeCase(scoring: Partial<GoldenCase["scoring"]>): GoldenCase {
  return {
    scoring: {
      target_platform: "x",
      target_date: "2026-02-27T00:00:00Z",
      kind: "upper_bound",
      input_date: "2026-05-17T00:00:00Z",
      note: "test",
      ...scoring,
    },
  } as GoldenCase;
}

function receipt(headwater: ReceiptCopy | null, costs: (number | null)[] = []): Receipt {
  return {
    input: null,
    headwater,
    searched: { platforms: ["x"], window: { start: "2025-01-01", end: "2026-06-01" }, not_covered: [] },
    rows: [],
    calls: costs.map((cost_usd, i) => ({
      call_id: `c${i}`,
      subnet: "desearch",
      netuid: 22,
      latency_ms: 100,
      cost_usd,
      status: "ok" as const,
    })),
  };
}

const copy = (posted_at: string): ReceiptCopy => ({ platform: "x", url: "https://x.com/a/status/1", posted_at });

describe("scoreCase", () => {
  const c = makeCase({});

  it("caps tolerance at the global window", () => {
    expect(toleranceDays(c, 7)).toBe(7);
  });

  it("caps tolerance at half the gap to the input", () => {
    const tight = makeCase({ target_date: "2026-05-16T00:00:00Z", input_date: "2026-05-17T00:00:00Z" });
    expect(toleranceDays(tight, 7)).toBe(0.5);
  });

  it("is a hit within tolerance and reports the gap", () => {
    const s = scoreCase(c, receipt(copy("2026-03-02T00:00:00Z")), 7);
    expect(s.outcome).toBe("hit");
    expect(s.gap_days).toBe(3);
  });

  it("is a miss outside tolerance", () => {
    expect(scoreCase(c, receipt(copy("2026-04-23T18:25:33Z")), 7).outcome).toBe("miss");
  });

  it("is a miss when nothing earlier is found", () => {
    expect(scoreCase(c, receipt(null), 7).outcome).toBe("miss");
  });

  it("ignores a 'headwater' that is not older than the input", () => {
    expect(scoreCase(c, receipt(copy("2026-05-17T00:00:00Z")), 7).outcome).toBe("miss");
  });

  it("flags copies older than the known earliest for review", () => {
    const s = scoreCase(c, receipt(copy("2026-01-01T00:00:00Z")), 7);
    expect(s.outcome).toBe("hit");
    expect(s.gap_days).toBeLessThan(0);
    expect(s.reason).toMatch(/review/);
  });

  it("treats a day-precision target as the whole day", () => {
    const day = makeCase({ target_date: "2026-02-27", kind: "exact" });
    expect(scoreCase(day, receipt(copy("2026-02-27T23:00:00Z")), 0).outcome).toBe("hit");
  });

  it("passes a negative only when nothing earlier is reported", () => {
    const neg = makeCase({ kind: "nothing_earlier", target_date: "2026-12-06T23:46:15Z", input_date: "2026-12-06T23:46:15Z" });
    expect(scoreCase(neg, receipt(null), 7).outcome).toBe("pass");
    expect(scoreCase(neg, receipt(copy("2026-12-01T00:00:00Z")), 7).outcome).toBe("fail");
  });

  it("records origin-unknown cases without scoring them", () => {
    const unknown = makeCase({ kind: "origin_unknown" });
    expect(scoreCase(unknown, receipt(copy("2026-03-01T00:00:00Z")), 7).outcome).toBe("recorded");
  });
});

describe("summary", () => {
  it("computes nearest-rank percentiles", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBeNull();
  });

  it("sums only reported costs", () => {
    expect(receiptCost(receipt(null, [0.001, null, 0.002]))).toEqual({ cost: 0.003, withCost: 2 });
    expect(receiptCost(receipt(null, [null]))).toEqual({ cost: null, withCost: 0 });
  });

  it("counts errors against the hit rate", () => {
    const base = { category: "recycled_old_photo", calls_total: 1, calls_with_cost: 1, receipt: null } as const;
    const results: CaseResult[] = [
      { ...base, id: "a", kind: "exact", status: "done", error: null, latency_ms: 1000, cost_usd: 0.01, score: { outcome: "hit", gap_days: 0, earliest_found_at: null, earliest_found_url: null, tolerance_days: 7, reason: "" } },
      { ...base, id: "b", kind: "exact", status: "error", error: "timeout", latency_ms: 2000, cost_usd: null, score: null },
    ];
    const s = summarize(results);
    expect(s.positives).toMatchObject({ scored: 2, hits: 1, errors: 1, hit_rate: 0.5 });
    expect(s.latency_ms.p95).toBe(2000);
  });
});

describe("containsQuote", () => {
  it("survives link markup spacing and curly quotes", () => {
    const page = "posted on X , includes the watermark for ‘Grok’ in the ( archived ) corner";
    expect(containsQuote(page, "posted on X, includes the watermark for 'Grok' in the (archived) corner")).toBe(true);
    expect(containsQuote(page, "posted on Facebook")).toBe(false);
  });
});
