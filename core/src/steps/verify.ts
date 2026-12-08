import type { CopyCandidate } from "../events.ts";
import { abortReasonText } from "../adapter.ts";
import { compareByTime } from "../dates.ts";
import { ImageInputError, type ImageRef, type SocialPost } from "../posts.ts";
import { quoteAppearsIn } from "../quoteCheck.ts";
import { MatcherEvidence, NETUID, type Copy, type MatchEvidence } from "../schema.ts";
import { abortable, CANCELLED, mapPool, plural, type TraceRun } from "./run.ts";
import type { TraceLimits } from "./types.ts";

export type UncheckedKind = "cancelled" | "matcher_unavailable" | "verify_deadline" | "candidate_timeout" | "image_unreadable" | "matcher_error";

export interface Unchecked {
  kind: UncheckedKind;
  detail: string;
}

export interface CandidateSelection {
  /** Candidates posted before the viral post, earliest first. */
  earlier: (SocialPost & { posted_at: string })[];
  /** Of those, the ones that can be compared: an image for an image input, text for a text input. */
  comparable: (SocialPost & { posted_at: string })[];
  /** The earliest `maxVerify` comparable candidates. */
  toCompare: (SocialPost & { posted_at: string })[];
  /** Comparable candidates beyond the limit. All are later than every candidate in `toCompare`. */
  overLimit: number;
  /** Earlier candidates with nothing to compare: no image for an image input, no text for a text input. */
  uncomparable: { count: number; missing: "image" | "text" };
}

export function selectCandidates(candidates: readonly SocialPost[], reference: Date, hasImage: boolean, maxVerify: number): CandidateSelection {
  const refMs = reference.getTime();
  const earlier = candidates
    .filter((p): p is SocialPost & { posted_at: string } => p.posted_at !== null && Date.parse(p.posted_at) < refMs)
    .sort(compareByTime);
  const comparable = earlier.filter((p) => (hasImage ? p.media.length > 0 : p.text.trim().length > 0));
  const toCompare = comparable.slice(0, maxVerify);
  return {
    earlier,
    comparable,
    toCompare,
    overLimit: comparable.length - toCompare.length,
    uncomparable: { count: earlier.length - comparable.length, missing: hasImage ? "image" : "text" },
  };
}

/** Why a candidate got no verdict. Only the matcher returning `verified: false` means "not a copy". */
function uncheckedFrom(err: unknown, stepSignal: AbortSignal, perCandidateMs: number): Unchecked {
  if (stepSignal.aborted) {
    const why = abortReasonText(stepSignal.reason);
    return { kind: why === CANCELLED ? "cancelled" : "verify_deadline", detail: `Not compared: ${why}` };
  }
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err);
  if (name === "MatcherUnavailableError") return { kind: "matcher_unavailable", detail: `Not compared: ${message}` };
  if (name === "ImageInputError") return { kind: "image_unreadable", detail: `Not compared: the image could not be loaded (${message})` };
  if (name === "TimeoutError") {
    return { kind: "candidate_timeout", detail: `Not compared: no answer within the ${perCandidateMs / 1000} s per-candidate limit` };
  }
  return { kind: "matcher_error", detail: `Not compared: the matcher failed (${message})` };
}

const notCompared = (detail: string): MatchEvidence => ({
  method: "not_compared",
  phash_distance: null,
  dhash_distance: null,
  inliers: null,
  inlier_ratio: null,
  verified: false,
  reason: detail,
});

export interface VerifyOutcome {
  /** Every candidate handed to the matcher, ordered by time: compared ones as `result`, skipped ones as `not_checked`. */
  copies: Copy[];
  unchecked: Unchecked[];
  compared: number;
}

/**
 * The verify step: each candidate, earliest first, goes to the matcher under its own time limit (or the
 * exact text check for a text input). Every candidate becomes a copy row; one the matcher never answered
 * for is `not_checked`, never a rejection.
 */
export async function runVerify(
  run: TraceRun,
  v: { toCompare: readonly (SocialPost & { posted_at: string })[]; image: ImageRef | null; caption: string | null; relatedOf: ReadonlyMap<SocialPost, string[]> },
): Promise<VerifyOutcome> {
  const { limits } = run;
  const copies: Copy[] = [];
  const unchecked: Unchecked[] = [];
  let compared = 0;
  await run.runStep("verify", async (signal) => {
    await mapPool(v.toCompare, limits.verifyConcurrency, async (p) => {
      const copyId = `${p.platform}_${p.id}`.replace(/[^A-Za-z0-9_-]/g, "_");
      const media = v.image ? (p.media.find((m) => m.type === "photo") ?? p.media[0]!) : null;
      const related = v.relatedOf.get(p) ?? [];
      const candidate: CopyCandidate = {
        platform: p.platform,
        subnet: p.subnet,
        netuid: NETUID[p.subnet],
        call_id: p.call_id,
        related_call_ids: related,
        author: p.author,
        posted_at: p.posted_at,
        caption: p.text,
        media_url: media?.url ?? null,
        url: p.url,
      };
      run.rowStarted(`copy.${copyId}`, `Comparing ${p.url}`, candidate);
      const { match, skip, imageNote } = await judge(run, v, p, media, signal);
      if (skip) unchecked.push(skip);
      else compared += 1;
      const copy: Copy = {
        platform: p.platform,
        subnet: p.subnet,
        netuid: NETUID[p.subnet],
        call_id: p.call_id,
        raw_response_url: p.raw_response_url,
        related_call_ids: related,
        state: skip ? "not_checked" : "result",
        reason: skip?.detail ?? null,
        copy_id: copyId,
        url: p.url,
        author: p.author,
        posted_at: p.posted_at,
        caption: p.text,
        media_url: media?.url ?? null,
        image_note: imageNote,
        match,
      };
      copies.push(copy);
      run.rowResult(`copy.${copyId}`, copy.state, copy.reason, [p.call_id, ...related], copy);
    });
  });
  copies.sort(compareByTime);
  return { copies, unchecked, compared };
}

async function judge(
  run: TraceRun,
  v: { image: ImageRef | null; caption: string | null },
  p: SocialPost,
  media: { url: string } | null,
  signal: AbortSignal,
): Promise<{ match: MatchEvidence; skip: Unchecked | null; imageNote: string | null }> {
  const { verifyTimeoutMs } = run.limits;
  if (signal.aborted) {
    const skip = uncheckedFrom(signal.reason, signal, verifyTimeoutMs);
    return { match: notCompared(skip.detail), skip, imageNote: null };
  }
  if (v.image && media) {
    if (run.fetchImage && !v.image.bytes) {
      const skip: Unchecked = { kind: "image_unreadable", detail: "Not compared: the viral image could not be downloaded" };
      return { match: notCompared(skip.detail), skip, imageNote: null };
    }
    const perCandidate = AbortSignal.any([signal, AbortSignal.timeout(verifyTimeoutMs)]);
    try {
      const candidate = await loadCandidate(run, media.url, perCandidate);
      const answer = MatcherEvidence.safeParse(await abortable(run.opts.verifyMatch(v.image, candidate, perCandidate), perCandidate));
      if (answer.success) return { match: answer.data, skip: null, imageNote: candidate.note ?? null };
      const skip: Unchecked = { kind: "matcher_error", detail: "Not compared: the matcher answered in a shape core does not accept" };
      return { match: notCompared(skip.detail), skip, imageNote: null };
    } catch (err) {
      const skip = uncheckedFrom(err, signal, verifyTimeoutMs);
      return { match: notCompared(skip.detail), skip, imageNote: null };
    }
  }
  const verified = v.caption ? quoteAppearsIn(v.caption, p.text) : false;
  return {
    imageNote: null,
    match: {
      method: "text_exact",
      phash_distance: null,
      dhash_distance: null,
      inliers: null,
      inlier_ratio: null,
      verified,
      reason: verified ? "the viral text appears verbatim in this post" : "the viral text does not appear verbatim",
    },
    skip: null,
  };
}

/**
 * Downloads a candidate image through core's guarded fetch, so the matcher gets bytes and never a URL
 * from a subnet response. With no fetcher (fixture runs) the candidate stays URL-only.
 */
async function loadCandidate(run: TraceRun, url: string, signal: AbortSignal): Promise<ImageRef> {
  if (!run.fetchImage) return { url };
  try {
    return { url, ...(await abortable(run.fetchImage(url, signal), signal)) };
  } catch (err) {
    if (signal.aborted) throw signal.reason;
    throw new ImageInputError(err instanceof Error ? err.message : String(err));
  }
}

/** "image matcher unavailable", "verify deadline reached after 0 of 6", "2 images could not be loaded", … */
export function uncheckedSummary(
  unchecked: readonly Unchecked[],
  compared: number,
  selected: number,
  overLimit: number,
  limits: TraceLimits,
): string {
  const count = (kind: UncheckedKind) => unchecked.filter((u) => u.kind === kind).length;
  const parts: string[] = [];
  if (count("cancelled") > 0) parts.push("the trace was cancelled");
  if (count("matcher_unavailable") > 0) parts.push("image matcher unavailable");
  if (count("verify_deadline") > 0) parts.push(`verify deadline reached after ${compared} of ${selected}`);
  const timeouts = count("candidate_timeout");
  if (timeouts > 0) parts.push(`${timeouts} hit the ${limits.verifyTimeoutMs / 1000} s per-candidate limit`);
  const unreadable = count("image_unreadable");
  if (unreadable > 0) parts.push(`${plural(unreadable, "image")} could not be loaded`);
  const errors = count("matcher_error");
  if (errors > 0) parts.push(plural(errors, "matcher error"));
  if (overLimit > 0) parts.push(`${overLimit} beyond the per-receipt limit of ${limits.maxVerify}`);
  return parts.join(", ");
}
