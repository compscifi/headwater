import type { Receipt } from "./receipt.js";
import type { MatchMethod } from "@headwater/core";
import { COVERED_PLATFORMS, type GoldenCase, type ScoringKind } from "./schema.js";

const DAY_MS = 86_400_000;

/**
 * - hit / miss: positive cases, counted in the hit rate.
 * - review: a verified copy older than the known earliest (or, for a nothing_earlier case,
 *   newer than an uncovered origin). Left out of every rate until a human checks it.
 * - pass / fail / inconclusive: nothing_earlier cases. Only `none_found` with every copy compared
 *   passes; a `not_checked` headwater, or any copy left `not_compared`, is inconclusive, never a pass.
 *
 * Copies the matcher never answered for (`not_checked`, `not_compared`) are unscored: never a
 * rejection, never a match. A positive case whose headwater could not be checked is still a miss,
 * so the hit rate is never raised by leaving cases out.
 * - recorded: run and stored but not scored (origin_unknown, text input).
 */
export type Outcome = "hit" | "miss" | "review" | "pass" | "fail" | "inconclusive" | "recorded";

export interface FoundCopy {
  url: string | null;
  posted_at: string;
  platform: string | null;
  subnet: string;
  call_id: string | null;
  raw_response_url: string | null;
  match_method: string | null;
  verified: boolean;
}

export interface CaseScore {
  outcome: Outcome;
  reason: string;
  headwater_state: Receipt["headwater"]["state"];
  /** The receipt's headwater, when its row is a `result`; `verified` says whether it may count. */
  found: FoundCopy | null;
  /** Days from the known earliest copy to the copy found; negative means older. */
  gap_days: number | null;
  /** Days from the copy found back to the input post. */
  gap_from_input_days: number | null;
  /** Latest date a found copy can have and still be a hit; null when the case is not scored as a hit. */
  deadline_at: string | null;
  /**
   * When the known origin is on a platform Headwater does not search: whether the receipt's
   * `searched.not_covered` names it. Null when the origin platform is covered or unknown.
   */
  not_covered_named: boolean | null;
  /** How the receipt's copies split. Not-compared copies are never read as a rejection or a match. */
  copies: CopyCounts;
}

export interface CopyCounts {
  /** Copies the matcher (or the exact text check) gave a verdict. */
  compared: number;
  /** Copies with no verdict: `not_checked` rows or `match.method: "not_compared"`. Unscored. */
  not_compared: number;
  /** Compared copies confirmed by a method that may confirm this receipt's input. */
  verified: number;
}

export const SCORED_POSITIVE_KINDS: readonly ScoringKind[] = ["exact", "upper_bound", "event_date"];

const isDateOnly = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);
export const toMs = (s: string): number => {
  const ms = Date.parse(isDateOnly(s) ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(ms)) throw new Error(`unparseable date ${s}`);
  return ms;
};
/** A day-precision target covers the whole day. */
const targetEndMs = (s: string): number => toMs(s) + (isDateOnly(s) ? DAY_MS : 0);
const round2 = (n: number): number => Math.round(n * 100) / 100;
const days = (ms: number): number => round2(ms / DAY_MS);

/** Positive cases with an image to match. Text-input cases are recorded instead. */
export const isScoredPositive = (c: GoldenCase): boolean =>
  SCORED_POSITIVE_KINDS.includes(c.scoring.kind) && c.trace_input.kind !== "text";

/**
 * The latest a found copy may be dated and still be a hit: the end of the target day plus
 * the tolerance, but never past halfway from the target to the input, so a hit is always
 * closer to the origin than to the viral post.
 */
export function deadlineMs(c: GoldenCase, maxToleranceDays: number): number {
  const start = toMs(c.scoring.target_date);
  const halfway = start + (toMs(c.scoring.input_date) - start) / 2;
  return Math.min(targetEndMs(c.scoring.target_date) + maxToleranceDays * DAY_MS, halfway);
}

/**
 * Methods that may confirm a copy of this receipt's input: the image matcher for an image, the exact
 * substring check for text. `none` is a rejection and `not_compared` is no verdict; neither confirms.
 */
export function confirmingMethods(receipt: Receipt): readonly MatchMethod[] {
  return receipt.input.kind === "text" ? ["text_exact"] : ["perceptual_hash", "orb_ransac"];
}

const isUnchecked = (copy: Receipt["copies"][number]): boolean => copy.state !== "result" || copy.match.method === "not_compared";

const isConfirmed = (copy: Receipt["copies"][number], methods: readonly MatchMethod[]): boolean =>
  !isUnchecked(copy) && copy.match.verified && methods.includes(copy.match.method);

export function countCopies(receipt: Receipt): CopyCounts {
  const methods = confirmingMethods(receipt);
  const unchecked = receipt.copies.filter(isUnchecked).length;
  return {
    compared: receipt.copies.length - unchecked,
    not_compared: unchecked,
    verified: receipt.copies.filter((c) => isConfirmed(c, methods)).length,
  };
}

type HeadwaterReading =
  | { kind: "none"; reason: string }
  | { kind: "unverified"; reason: string; found: FoundCopy }
  | { kind: "verified"; found: FoundCopy };

function headwaterProblem(receipt: Receipt, copy: Receipt["copies"][number] | undefined): string | null {
  const hw = receipt.headwater;
  if (!hw.call_id || !hw.raw_response_url) return "headwater row is not linked to a call and raw response";
  if (!copy) return `headwater copy ${hw.copy_id ?? "(none)"} is not in copies[]`;
  if (!isConfirmed(copy, confirmingMethods(receipt))) {
    const { method, verified } = copy.match;
    const what = receipt.input.kind === "text" ? "the exact text check" : "the image matcher";
    return `copy was not confirmed by ${what} (${copy.state}, ${method}, verified=${verified})`;
  }
  if (hw.posted_at === null || toMs(copy.posted_at) !== toMs(hw.posted_at)) return "headwater date does not match its copy";
  return null;
}

/**
 * A headwater counts only if its row is a real result linked to its call and raw response,
 * and its copy was confirmed by the local matcher.
 */
export function readHeadwater(receipt: Receipt): HeadwaterReading {
  const hw = receipt.headwater;
  if (hw.state !== "result") {
    const why = hw.reason ?? "no reason given";
    return { kind: "none", reason: hw.state === "none_found" ? `no earlier copy found: ${why}` : `${hw.state}: ${why}` };
  }
  if (!hw.posted_at) return { kind: "none", reason: "headwater row has no date" };
  const copy = hw.copy_id === null ? undefined : receipt.copies.find((c) => c.copy_id === hw.copy_id);
  const found: FoundCopy = {
    url: hw.url,
    posted_at: hw.posted_at,
    platform: hw.platform,
    subnet: hw.subnet,
    call_id: hw.call_id,
    raw_response_url: hw.raw_response_url,
    match_method: copy?.match.method ?? null,
    verified: false,
  };
  const problem = headwaterProblem(receipt, copy);
  if (problem) return { kind: "unverified", reason: `unverified headwater: ${problem}`, found };
  return { kind: "verified", found: { ...found, verified: true } };
}

const normPlatform = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function notCoveredNamed(c: GoldenCase, receipt: Receipt): boolean | null {
  const origin = c.expected_earliest.platform;
  if (origin === "unknown" || (COVERED_PLATFORMS as readonly string[]).includes(origin)) return null;
  return receipt.searched.not_covered.some((p) => normPlatform(p) === normPlatform(origin));
}

const sameUrl = (a: string, b: string): boolean => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

export function scoreCase(c: GoldenCase, receipt: Receipt, maxToleranceDays: number): CaseScore {
  const { kind, target_date, input_date, confirmed_older_copies } = c.scoring;
  const reading = readHeadwater(receipt);
  const found = reading.kind === "none" ? null : reading.found;
  const foundMs = found ? toMs(found.posted_at) : null;
  const inputMs = toMs(input_date);
  const earlier = foundMs !== null && foundMs < inputMs;
  const scoredPositive = isScoredPositive(c);
  const deadline = scoredPositive ? deadlineMs(c, maxToleranceDays) : null;
  const copies = countCopies(receipt);
  const uncheckedNote = copies.not_compared > 0 ? `; ${copies.not_compared} earlier candidates were not compared, so an earlier copy may exist` : "";

  const result = (outcome: Outcome, reason: string): CaseScore => ({
    outcome,
    reason,
    headwater_state: receipt.headwater.state,
    found,
    gap_days: foundMs === null ? null : days(foundMs - toMs(target_date)),
    gap_from_input_days: foundMs === null ? null : days(inputMs - foundMs),
    deadline_at: deadline === null ? null : new Date(deadline).toISOString(),
    not_covered_named: notCoveredNamed(c, receipt),
    copies,
  });

  if (kind === "origin_unknown") {
    return result("recorded", reading.kind === "verified" && earlier ? "verified earlier copy found; needs human review" : "recorded, not scored");
  }
  if (SCORED_POSITIVE_KINDS.includes(kind) && !scoredPositive) {
    return result("recorded", "text input: the matcher has no image to confirm, so the case is recorded, not scored");
  }

  if (kind === "nothing_earlier") {
    if (reading.kind === "none") {
      if (receipt.headwater.state !== "none_found") return result("inconclusive", reading.reason);
      return copies.not_compared > 0 ? result("inconclusive", `${reading.reason}${uncheckedNote}`) : result("pass", reading.reason);
    }
    if (!earlier) return result("fail", "headwater row is not older than the input");
    if (reading.kind === "verified" && foundMs >= toMs(target_date)) {
      return result("review", "verified copy between the known origin (not covered) and the input; needs human review");
    }
    return result("fail", `reported an earlier copy at ${reading.found.posted_at}`);
  }

  if (reading.kind !== "verified") return result("miss", `${reading.reason}${uncheckedNote}`);
  const url = reading.found.url;
  if (!earlier || deadline === null) return result("miss", "headwater is not older than the input");
  if (url && confirmed_older_copies.some((u) => sameUrl(u, url))) return result("hit", "a human-confirmed older copy");
  if (foundMs < toMs(target_date)) return result("review", "verified copy older than the known earliest; needs human review");
  if (foundMs <= deadline) return result("hit", "verified copy within tolerance of the known earliest");
  return result("miss", `earliest verified copy is outside the tolerance${uncheckedNote}`);
}
