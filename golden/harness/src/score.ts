import type { Receipt } from "./receipt.js";
import type { GoldenCase, ScoringKind } from "./schema.js";

const DAY_MS = 86_400_000;

export type Outcome = "hit" | "miss" | "pass" | "fail" | "recorded";

export interface CaseScore {
  outcome: Outcome;
  /** Days from the known earliest copy to the earliest copy Headwater found; negative means Headwater found an older one. */
  gap_days: number | null;
  earliest_found_at: string | null;
  earliest_found_url: string | null;
  tolerance_days: number | null;
  reason: string;
}

export const SCORED_POSITIVE_KINDS: readonly ScoringKind[] = ["exact", "upper_bound", "event_date"];

const isDateOnly = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);
const toMs = (s: string): number => {
  const ms = Date.parse(isDateOnly(s) ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(ms)) throw new Error(`unparseable date ${s}`);
  return ms;
};
/** A day-precision target covers the whole day. */
const targetEndMs = (s: string): number => toMs(s) + (isDateOnly(s) ? DAY_MS : 0);
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Tolerance is the global window, capped at half the distance between the known
 * earliest copy and the input, so a hit is always closer to the origin than to
 * the post we started from.
 */
export function toleranceDays(c: GoldenCase, maxDays: number): number {
  const halfGap = (toMs(c.scoring.input_date) - targetEndMs(c.scoring.target_date)) / 2 / DAY_MS;
  return Math.max(0, Math.min(maxDays, halfGap));
}

export function scoreCase(c: GoldenCase, receipt: Receipt, maxToleranceDays: number): CaseScore {
  const { kind, target_date, input_date } = c.scoring;
  const found = receipt.headwater;
  const foundMs = found ? toMs(found.posted_at) : null;
  // A "headwater" that is not older than the input is not an earlier copy.
  const earlier = found !== null && foundMs !== null && foundMs < toMs(input_date) ? found : null;
  const gapDays = earlier && foundMs !== null ? round2((foundMs - toMs(target_date)) / DAY_MS) : null;
  const base = {
    gap_days: gapDays,
    earliest_found_at: earlier?.posted_at ?? null,
    earliest_found_url: earlier?.url ?? null,
  };

  if (kind === "origin_unknown") {
    return {
      ...base,
      outcome: "recorded",
      tolerance_days: null,
      reason: earlier ? "earlier copy found; needs human review" : "no earlier copy found",
    };
  }

  if (kind === "nothing_earlier") {
    return earlier
      ? { ...base, outcome: "fail", tolerance_days: null, reason: `reported an earlier copy at ${earlier.posted_at}` }
      : { ...base, outcome: "pass", tolerance_days: null, reason: "no earlier copy found" };
  }

  const tol = toleranceDays(c, maxToleranceDays);
  if (!earlier || foundMs === null) {
    return { ...base, outcome: "miss", tolerance_days: round2(tol), reason: "no earlier copy found" };
  }
  const deadline = targetEndMs(target_date) + tol * DAY_MS;
  if (foundMs <= deadline) {
    const older = foundMs < toMs(target_date);
    return {
      ...base,
      outcome: "hit",
      tolerance_days: round2(tol),
      reason: older ? "found a copy older than the known earliest; review" : "within tolerance of the known earliest",
    };
  }
  return {
    ...base,
    outcome: "miss",
    tolerance_days: round2(tol),
    reason: "earliest copy found is outside the tolerance",
  };
}
