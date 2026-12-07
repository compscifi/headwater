import type { Receipt } from "./receipt.js";
import type { MatchMethod } from "@headwater/core";
import { COVERED_PLATFORMS, type GoldenCase, type ScoringKind } from "./schema.js";

const DAY_MS = 86_400_000;

/**
 * - hit / miss: positive cases, counted in the hit rate.
 * - false_match: the verified headwater is a URL a human listed in `scoring.rejected_copies` (not the same
 *   image, or not an earlier copy). A false positive; it also counts against the hit rate, since the true
 *   earliest copy was not found.
 * - review: a verified copy older than the known earliest (or, for a nothing_earlier case,
 *   newer than an uncovered origin). Left out of every rate until a human checks it.
 * - pass / fail / inconclusive: nothing_earlier cases, scored on the copies rather than on whether a
 *   headwater exists. A copy the matcher confirmed dated before the input fails; so does a headwater row
 *   naming an earlier copy the matcher did not confirm. A `not_checked` headwater, or a `not_compared`
 *   copy dated before the input, is inconclusive. Anything else passes, including a receipt whose only
 *   matches are later mirrors of the input.
 *
 * Copies the matcher never answered for (`not_checked`, `not_compared`) are unscored: never a
 * rejection, never a match. A positive case whose headwater could not be checked is still a miss,
 * so the hit rate is never raised by leaving cases out.
 * - recorded: run and stored but not scored (origin_unknown, text input).
 */
export type Outcome = "hit" | "miss" | "false_match" | "review" | "pass" | "fail" | "inconclusive" | "recorded";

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
  /**
   * True when the found copy's URL is in `confirmed_older_copies` or `rejected_copies`: a person has looked at it.
   * A hit that is not reviewed has only passed the date and matcher checks.
   */
  reviewed: boolean;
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

/**
 * Positive cases the pipeline can be scored on: an image to match. Text inputs and video media are run and
 * recorded instead. Core's handling of a video post is unverified until Gate 0 (whether a video's media_url is
 * a poster or the video file), so a video case could measure a missing feature, not the subnets' recall.
 * The rule keys on the input media only; a case whose known origin is a video is still scored.
 */
export const isScoredPositive = (c: GoldenCase): boolean =>
  SCORED_POSITIVE_KINDS.includes(c.scoring.kind) && c.trace_input.kind !== "text" && c.media.type === "image";

/**
 * The latest a found copy may be dated and still be a hit: the end of the target day plus
 * the tolerance, but never past halfway from the target to the input, so a hit is always
 * closer to the origin than to the viral post. For a day-precision target the halfway point
 * is measured from the end of that day when the input comes later, so a correct copy posted
 * late on the target day still hits.
 *
 * One exception: a day-precision target with an input that falls on that same day. Nothing says when in the
 * day the origin was posted, so a copy anywhere earlier that day, up to the input time, is a hit. Halving
 * from 00:00Z would score a correct origin posted in the afternoon as a miss.
 */
export function deadlineMs(c: GoldenCase, maxToleranceDays: number): number {
  const start = toMs(c.scoring.target_date);
  const end = targetEndMs(c.scoring.target_date);
  const input = toMs(c.scoring.input_date);
  if (isDateOnly(c.scoring.target_date) && input >= start && input < end) return input;
  const anchor = end < input ? end : start;
  return Math.min(end + maxToleranceDays * DAY_MS, anchor + (input - anchor) / 2);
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
  const { kind, target_date, input_date, confirmed_older_copies, rejected_copies = [] } = c.scoring;
  const reading = readHeadwater(receipt);
  const found = reading.kind === "none" ? null : reading.found;
  const foundMs = found ? toMs(found.posted_at) : null;
  const inputMs = toMs(input_date);
  const earlier = foundMs !== null && foundMs < inputMs;
  const scoredPositive = isScoredPositive(c);
  const deadline = scoredPositive ? deadlineMs(c, maxToleranceDays) : null;
  const copies = countCopies(receipt);
  const beforeInput = (copy: Receipt["copies"][number]) => toMs(copy.posted_at) < inputMs;
  const uncheckedEarlier = receipt.copies.filter((cp) => isUnchecked(cp) && beforeInput(cp)).length;
  const uncheckedNote = uncheckedEarlier > 0 ? `; ${uncheckedEarlier} earlier candidates were not compared, so an earlier copy may exist` : "";

  const result = (outcome: Outcome, reason: string): CaseScore => ({
    outcome,
    reason,
    headwater_state: receipt.headwater.state,
    found,
    gap_days: foundMs === null ? null : days(foundMs - toMs(target_date)),
    gap_from_input_days: foundMs === null ? null : days(inputMs - foundMs),
    deadline_at: deadline === null ? null : new Date(deadline).toISOString(),
    not_covered_named: notCoveredNamed(c, receipt),
    reviewed: found?.url ? [...confirmed_older_copies, ...rejected_copies].some((u) => sameUrl(u, found.url ?? "")) : false,
    copies,
  });

  if (kind === "origin_unknown") {
    return result("recorded", reading.kind === "verified" && earlier ? "verified earlier copy found; needs human review" : "recorded, not scored");
  }
  if (SCORED_POSITIVE_KINDS.includes(kind) && !scoredPositive) {
    const why = c.media.type === "video" ? "video media: core's handling of video posts is unverified until Gate 0" : "text input: the matcher has no image to confirm";
    return result("recorded", `${why}, so the case is recorded, not scored`);
  }

  if (kind === "nothing_earlier") {
    const methods = confirmingMethods(receipt);
    const confirmedEarlier = receipt.copies
      .filter((cp) => isConfirmed(cp, methods) && beforeInput(cp))
      .sort((a, b) => toMs(a.posted_at) - toMs(b.posted_at));
    const originMs = toMs(target_date);
    const predating = confirmedEarlier.find((cp) => toMs(cp.posted_at) < originMs);
    if (predating) {
      return result("fail", `confirmed copy dated ${predating.posted_at}, before the ${originMs < inputMs ? "known origin" : "input"}`);
    }
    if (confirmedEarlier.length > 0) {
      return result("review", "verified copy between the known origin (not covered) and the input; needs human review");
    }
    if (reading.kind === "unverified" && earlier) {
      return result("fail", `the receipt names an earlier copy the matcher did not confirm (${reading.reason})`);
    }
    if (reading.kind === "none" && receipt.headwater.state === "not_checked") return result("inconclusive", reading.reason);
    if (uncheckedEarlier > 0) return result("inconclusive", `no confirmed earlier copy${uncheckedNote}`);
    const later = copies.verified;
    return result("pass", later > 0 ? `no earlier copy found; only later copies found (${later} confirmed, dated at or after the input)` : "no earlier copy found");
  }

  if (reading.kind !== "verified") return result("miss", `${reading.reason}${uncheckedNote}`);
  const url = reading.found.url;
  if (!earlier || deadline === null) return result("miss", "headwater is not older than the input");
  if (url && rejected_copies.some((u) => sameUrl(u, url))) {
    return result("false_match", "the verified headwater is a copy a human reviewed and rejected (rejected_copies)");
  }
  if (url && confirmed_older_copies.some((u) => sameUrl(u, url))) return result("hit", "a human-confirmed older copy");
  if (foundMs < toMs(target_date)) return result("review", "verified copy older than the known earliest; needs human review");
  if (foundMs <= deadline) return result("hit", "verified copy within tolerance of the known earliest");
  return result("miss", `earliest verified copy is outside the tolerance${uncheckedNote}`);
}
