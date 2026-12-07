import type { Receipt } from "./receipt.js";
import type { CaseScore } from "./score.js";
import { SCORED_POSITIVE_KINDS } from "./score.js";
import type { Category, ScoringKind } from "./schema.js";

export interface CaseResult {
  id: string;
  category: Category;
  kind: ScoringKind;
  status: "done" | "error";
  score: CaseScore | null;
  latency_ms: number | null;
  cost_usd: number | null;
  calls_total: number;
  calls_with_cost: number;
  error: string | null;
  receipt: Receipt | null;
}

export interface RunSummary {
  positives: { scored: number; hits: number; misses: number; errors: number; hit_rate: number | null };
  negatives: { scored: number; passes: number; fails: number; errors: number; pass_rate: number | null };
  recorded: number;
  latency_ms: { p50: number | null; p95: number | null; max: number | null };
  cost_usd: { total_known: number; mean_per_receipt: number | null; calls_without_cost: number };
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? null;
}

/** Sum of the costs the subnets reported; null when no call reported one. */
export function receiptCost(receipt: Receipt): { cost: number | null; withCost: number } {
  const known = receipt.calls.map((c) => c.cost_usd).filter((c): c is number => c !== null);
  return { cost: known.length ? known.reduce((a, b) => a + b, 0) : null, withCost: known.length };
}

export function summarize(results: CaseResult[]): RunSummary {
  const positives = results.filter((r) => SCORED_POSITIVE_KINDS.includes(r.kind));
  const negatives = results.filter((r) => r.kind === "nothing_earlier");
  const count = (rs: CaseResult[], outcome: string) => rs.filter((r) => r.score?.outcome === outcome).length;
  const errors = (rs: CaseResult[]) => rs.filter((r) => r.status === "error").length;
  const rate = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);

  const hits = count(positives, "hit");
  const passes = count(negatives, "pass");
  const latencies = results.map((r) => r.latency_ms).filter((l): l is number => l !== null);
  const costs = results.map((r) => r.cost_usd).filter((c): c is number => c !== null);
  const totalKnown = costs.reduce((a, b) => a + b, 0);

  return {
    positives: {
      scored: positives.length,
      hits,
      misses: count(positives, "miss"),
      errors: errors(positives),
      hit_rate: rate(hits, positives.length),
    },
    negatives: {
      scored: negatives.length,
      passes,
      fails: count(negatives, "fail"),
      errors: errors(negatives),
      pass_rate: rate(passes, negatives.length),
    },
    recorded: results.filter((r) => r.kind === "origin_unknown").length,
    latency_ms: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), max: percentile(latencies, 100) },
    cost_usd: {
      total_known: Math.round(totalKnown * 1e6) / 1e6,
      mean_per_receipt: costs.length ? Math.round((totalKnown / costs.length) * 1e6) / 1e6 : null,
      calls_without_cost: results.reduce((n, r) => n + (r.calls_total - r.calls_with_cost), 0),
    },
  };
}

const fmt = (v: number | null, digits = 2): string => (v === null ? "–" : v.toFixed(digits));
const pct = (v: number | null): string => (v === null ? "–" : `${(v * 100).toFixed(1)}%`);

export function toMarkdown(runId: string, toleranceDays: number, results: CaseResult[], s: RunSummary): string {
  const lines = [
    `# Golden set run ${runId}`,
    "",
    `Tolerance: at most ${toleranceDays} days after the known earliest copy, and never more than half the way to the input post.`,
    "",
    `- Trace hit rate: ${s.positives.hits}/${s.positives.scored} (${pct(s.positives.hit_rate)}); errors count as misses (${s.positives.errors} errors).`,
    `- Honest negatives: ${s.negatives.passes}/${s.negatives.scored} said "no earlier copy found" (${s.negatives.errors} errors).`,
    `- Origin-unknown cases recorded for review: ${s.recorded}.`,
    `- Latency p50 / p95 / max: ${fmt(s.latency_ms.p50 === null ? null : s.latency_ms.p50 / 1000, 1)} s / ${fmt(s.latency_ms.p95 === null ? null : s.latency_ms.p95 / 1000, 1)} s / ${fmt(s.latency_ms.max === null ? null : s.latency_ms.max / 1000, 1)} s.`,
    `- Reported cost: $${s.cost_usd.total_known.toFixed(4)} total, $${fmt(s.cost_usd.mean_per_receipt, 4)} mean per receipt; ${s.cost_usd.calls_without_cost} calls reported no cost.`,
    "",
    "| Case | Kind | Result | Gap (days) | Earliest found | Latency (s) | Cost (USD) | Note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of results) {
    const result = r.status === "error" ? "error" : (r.score?.outcome ?? "–");
    const note = (r.error ?? r.score?.reason ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 120);
    lines.push(
      `| ${r.id} | ${r.kind} | ${result} | ${fmt(r.score?.gap_days ?? null)} | ${r.score?.earliest_found_at ?? "–"} | ${fmt(r.latency_ms === null ? null : r.latency_ms / 1000, 1)} | ${fmt(r.cost_usd, 4)} | ${note} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
