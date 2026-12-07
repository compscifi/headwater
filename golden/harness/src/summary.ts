import type { CallRecord, Receipt } from "./receipt.js";
import { type CaseScore, countCopies, type Outcome } from "./score.js";
import type { Category, ScoringKind, TraceInput } from "./schema.js";

export interface ReceiptCost {
  /** Costs the subnets themselves reported on live calls (Desearch `X-Desearch-Cost-Usd`, or a cost in the body). */
  reported_usd: number;
  /** List-price estimates on live calls; never added to the reported figure. */
  estimated_usd: number;
  /** Live calls with no cost at all. */
  unpriced_calls: number;
  live_calls: number;
}

export interface CaseResult {
  id: string;
  category: Category;
  kind: ScoringKind;
  input_kind: TraceInput["kind"];
  status: "done" | "error";
  score: CaseScore | null;
  /** Harness wall-clock time for the whole receipt. */
  latency_ms: number | null;
  receipt_mode: Receipt["mode"] | null;
  timings: Receipt["timings"] | null;
  cost: ReceiptCost | null;
  /** The drift row as the receipt gave it. Recorded for review; drift is not scored yet. */
  drift: { state: Receipt["drift"]["state"]; label: Receipt["drift"]["label"] } | null;
  error: string | null;
  receipt: Receipt | null;
  /** What came back when it failed core's Receipt schema, kept for debugging. */
  invalid_receipt?: unknown;
}

export interface Rate {
  scored: number;
  hits: number;
  hit_rate: number | null;
}

/** Computed only for a live run. A rehearsal computes no rate of any kind. */
export interface Rates {
  positives: Rate & { misses: number; errors: number };
  by_category: Partial<Record<Category, Rate>>;
  by_kind: Partial<Record<ScoringKind, Rate>>;
  negatives: { scored: number; passes: number; fails: number; inconclusive: number; errors: number; pass_rate: number | null };
}

export interface RunSummary {
  /** "live" only when every receipt is live (see `isLiveReceipt`). */
  label: "live" | "rehearsal";
  /** Receipts that made the run a rehearsal: `local`, `fixture` or `mixed` mode, or any replayed call. */
  not_live: { id: string; mode: Receipt["mode"]; fixture: boolean }[];
  /** Copies across every receipt. Not-compared copies are unscored. */
  copies: { compared: number; not_compared: number; verified: number };
  /** Null in a rehearsal: its per-case outcomes are a pipeline check, not a measurement. */
  rates: Rates | null;
  review: { id: string; url: string | null; posted_at: string | null; reason: string }[];
  recorded: string[];
  not_covered: { checked: number; named: number; missing: string[] };
  latency_ms: { p50: number | null; p95: number | null; max: number | null };
  receipt_total_ms: { p50: number | null; p95: number | null };
  step_p95_ms: Record<string, number | null>;
  cost_usd: {
    reported_total: number;
    reported_mean_per_receipt: number | null;
    estimated_total: number;
    unpriced_calls: number;
  };
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? null;
}

const REPORTED_SOURCES: ReadonlySet<string> = new Set(["x_desearch_cost_usd_header", "body_cost_usd"]);
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Cost from the call records, live calls only. Core's own `receipt.cost` is kept in the
 * receipt, but a fixture call's replayed header must never count as a reported cost.
 */
export function receiptCost(receipt: Receipt): ReceiptCost {
  const live = receipt.calls.filter((c: CallRecord) => c.mode === "live");
  const sum = (calls: CallRecord[]) => round6(calls.reduce((n, c) => n + (c.cost_usd ?? 0), 0));
  return {
    reported_usd: sum(live.filter((c) => c.cost_usd !== null && c.cost_source !== null && REPORTED_SOURCES.has(c.cost_source))),
    estimated_usd: sum(live.filter((c) => c.cost_usd !== null && c.cost_source === "estimate_from_list_price")),
    unpriced_calls: live.filter((c) => c.cost_usd === null).length,
    live_calls: live.length,
  };
}

/**
 * A receipt counts toward a headline rate only if every subnet answer in it is live: `mode: "live"`,
 * nothing replayed, and at least one live call. `local` (no subnet call at all), `fixture` and `mixed`
 * receipts never count.
 */
export function isLiveReceipt(receipt: Receipt): boolean {
  if (receipt.mode !== "live" || receipt.fixture || receipt.fixture_kinds.length > 0) return false;
  if (receipt.calls.some((c) => c.mode === "fixture" || c.fixture_kind !== null || c.cost_source === "fixture")) return false;
  return receipt.calls.some((c) => c.mode === "live");
}

const POSITIVE_KINDS: readonly ScoringKind[] = ["exact", "upper_bound", "event_date"];
const rateOf = (n: number, d: number): number | null => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);
const outcomeOf = (r: CaseResult): Outcome | "error" => (r.status === "error" ? "error" : (r.score?.outcome ?? "error"));

/** Cases that count toward the hit rate: hits, misses and errors. Review and recorded cases are left out. */
function inHitRate(r: CaseResult): boolean {
  if (!POSITIVE_KINDS.includes(r.kind) || r.input_kind === "text") return false;
  const o = outcomeOf(r);
  return o === "hit" || o === "miss" || o === "error";
}

const count = (rs: CaseResult[], o: Outcome | "error") => rs.filter((r) => outcomeOf(r) === o).length;

function rate(rs: CaseResult[]): Rate {
  const scored = rs.filter(inHitRate);
  const hits = count(scored, "hit");
  return { scored: scored.length, hits, hit_rate: rateOf(hits, scored.length) };
}

function groupRates<K extends string>(rs: CaseResult[], key: (r: CaseResult) => K): Partial<Record<K, Rate>> {
  const groups = new Map<K, CaseResult[]>();
  for (const r of rs.filter(inHitRate)) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return Object.fromEntries([...groups].map(([k, g]) => [k, rate(g)])) as Partial<Record<K, Rate>>;
}

function liveRates(results: CaseResult[]): Rates {
  const positives = results.filter(inHitRate);
  const negScored = results.filter((r) => r.kind === "nothing_earlier" && outcomeOf(r) !== "review");
  return {
    positives: { ...rate(positives), misses: count(positives, "miss"), errors: count(positives, "error") },
    by_category: groupRates(results, (r) => r.category),
    by_kind: groupRates(results, (r) => r.kind),
    negatives: {
      scored: negScored.length,
      passes: count(negScored, "pass"),
      fails: count(negScored, "fail"),
      inconclusive: count(negScored, "inconclusive"),
      errors: count(negScored, "error"),
      pass_rate: rateOf(count(negScored, "pass"), negScored.length),
    },
  };
}

export function summarize(results: CaseResult[]): RunSummary {
  const withReceipt = results.filter((r): r is CaseResult & { receipt: Receipt } => r.receipt !== null);
  const notLive = withReceipt.filter((r) => !isLiveReceipt(r.receipt));
  const live = withReceipt.length > 0 && notLive.length === 0;
  const copyCounts = withReceipt.map((r) => countCopies(r.receipt));
  const total = (k: keyof ReturnType<typeof countCopies>) => copyCounts.reduce((n, c) => n + c[k], 0);
  const notCovered = results.filter((r) => r.score?.not_covered_named != null);

  const latencies = results.map((r) => r.latency_ms).filter((l): l is number => l !== null);
  const totals = results.map((r) => r.timings?.total_ms).filter((t): t is number => t !== undefined);
  const stepDurations = new Map<string, number[]>();
  for (const r of results) {
    for (const s of r.timings?.steps ?? []) stepDurations.set(s.step, [...(stepDurations.get(s.step) ?? []), s.duration_ms]);
  }
  const costs = results.flatMap((r) => (r.cost ? [r.cost] : []));
  const reportedTotal = round6(costs.reduce((n, c) => n + c.reported_usd, 0));

  return {
    label: live ? "live" : "rehearsal",
    not_live: notLive.map((r) => ({ id: r.id, mode: r.receipt.mode, fixture: r.receipt.fixture })),
    copies: { compared: total("compared"), not_compared: total("not_compared"), verified: total("verified") },
    rates: live ? liveRates(results) : null,
    review: results
      .filter((r) => outcomeOf(r) === "review")
      .map((r) => ({
        id: r.id,
        url: r.score?.found?.url ?? null,
        posted_at: r.score?.found?.posted_at ?? null,
        reason: r.score?.reason ?? "",
      })),
    recorded: results.filter((r) => outcomeOf(r) === "recorded").map((r) => r.id),
    not_covered: {
      checked: notCovered.length,
      named: notCovered.filter((r) => r.score?.not_covered_named === true).length,
      missing: notCovered.filter((r) => r.score?.not_covered_named === false).map((r) => r.id),
    },
    latency_ms: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), max: percentile(latencies, 100) },
    receipt_total_ms: { p50: percentile(totals, 50), p95: percentile(totals, 95) },
    step_p95_ms: Object.fromEntries([...stepDurations].map(([step, ds]) => [step, percentile(ds, 95)])),
    cost_usd: {
      reported_total: reportedTotal,
      reported_mean_per_receipt: costs.length ? round6(reportedTotal / costs.length) : null,
      estimated_total: round6(costs.reduce((n, c) => n + c.estimated_usd, 0)),
      unpriced_calls: costs.reduce((n, c) => n + c.unpriced_calls, 0),
    },
  };
}

const fmt = (v: number | null | undefined, digits = 2): string => (v == null ? "–" : v.toFixed(digits));
const pct = (v: number | null): string => (v === null ? "–" : `${(v * 100).toFixed(1)}%`);
const secs = (ms: number | null | undefined): string => fmt(ms == null ? null : ms / 1000, 1);

const rateLine = (r: Rate): string => `${r.hits}/${r.scored} (${pct(r.hit_rate)})`;

function rateLines(rates: Rates | null): string[] {
  if (!rates) {
    return [
      "- Hit rate: not computed (rehearsal).",
      "- Honest-negative pass rate: not computed (rehearsal).",
    ];
  }
  const { positives, by_category, by_kind, negatives } = rates;
  return [
    `- Trace hit rate: ${rateLine(positives)}; errors count as misses (${positives.errors} errors).`,
    ...Object.entries(by_category).map(([k, r]) => `  - ${k}: ${rateLine(r as Rate)}`),
    `- By scoring kind: ${Object.entries(by_kind).map(([k, r]) => `${k} ${rateLine(r as Rate)}`).join(", ") || "–"}.`,
    `- Honest negatives: ${negatives.passes}/${negatives.scored} said "no earlier copy found" (${negatives.inconclusive} not fully checked, ${negatives.errors} errors).`,
  ];
}

export function toMarkdown(runId: string, toleranceDays: number, results: CaseResult[], s: RunSummary): string {
  const rehearsal = s.label === "rehearsal";
  const lines = [
    `# Golden set run ${runId}${rehearsal ? " (rehearsal)" : ""}`,
    "",
    rehearsal
      ? `**Rehearsal, not a measured result.** ${s.not_live.length ? `Not live: ${s.not_live.map((r) => `${r.id} (${r.mode}${r.fixture ? ", replayed fixtures" : ""})`).join(", ")}.` : "No receipt came back."} No rate is computed from this run; the table below is a pipeline check only.`
      : "Every receipt in this run came from live subnet calls.",
    "",
    `A hit needs a verified image match dated no earlier than the known earliest copy and no later than ${toleranceDays} days after it, and never more than halfway to the input post. Older verified copies go to review.`,
    "",
    ...rateLines(s.rates),
    `- Review (left out of every rate until a human checks): ${s.review.map((r) => r.id).join(", ") || "none"}.`,
    `- Recorded, not scored: ${s.recorded.join(", ") || "none"}.`,
    `- Copies: ${s.copies.compared} compared (${s.copies.verified} verified), ${s.copies.not_compared} not compared and left unscored.`,
    `- Uncovered origin platform named in "not covered": ${s.not_covered.named} of ${s.not_covered.checked} cases${s.not_covered.missing.length ? ` (missing: ${s.not_covered.missing.join(", ")})` : ""}.`,
    `- Latency, harness wall clock, p50 / p95 / max: ${secs(s.latency_ms.p50)} s / ${secs(s.latency_ms.p95)} s / ${secs(s.latency_ms.max)} s. Receipt total p95: ${secs(s.receipt_total_ms.p95)} s.`,
    `- Step p95: ${Object.entries(s.step_p95_ms).map(([k, v]) => `${k} ${secs(v)} s`).join(", ") || "–"}.`,
    `- Cost reported by the subnets: $${s.cost_usd.reported_total.toFixed(4)} total, $${fmt(s.cost_usd.reported_mean_per_receipt, 4)} mean per receipt. List-price estimates, not reported: $${s.cost_usd.estimated_total.toFixed(4)}. ${s.cost_usd.unpriced_calls} live calls carried no cost.`,
    "",
    "| Case | Kind | Result | Gap (days) | Earliest found | Drift (not scored) | Latency (s) | Reported cost (USD) | Note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of results) {
    const note = (r.error ?? r.score?.reason ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 120);
    lines.push(
      `| ${r.id} | ${r.kind} | ${outcomeOf(r)} | ${fmt(r.score?.gap_days)} | ${r.score?.found?.posted_at ?? "–"} | ${r.drift?.label ?? r.drift?.state ?? "–"} | ${secs(r.latency_ms)} | ${fmt(r.cost?.reported_usd, 4)} | ${note} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
