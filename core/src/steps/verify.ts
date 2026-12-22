import type { CopyCandidate } from "../events.ts";
import { abortReasonText } from "../adapter.ts";
import { compareByTime, type SearchWindow } from "../dates.ts";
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
  /** At most `maxVerify` comparable candidates, in the order they are compared. */
  toCompare: (SocialPost & { posted_at: string })[];
  /** Comparable candidates beyond the limit. Any of them may be earlier than a compared one. */
  overLimit: (SocialPost & { posted_at: string })[];
  /** Earlier candidates with nothing to compare: no image for an image input, no text for a text input. */
  uncomparable: { count: number; missing: "image" | "text" };
}

/**
 * Picks what to compare. When there are more candidates than the limit, each window gets its share in turn, so a
 * busy year of old posts cannot crowd out the day an original went up. Inside a window the posts a search ranked
 * highest go first, then the earliest.
 */
export function selectCandidates(
  candidates: readonly SocialPost[],
  c: { reference: Date; hasImage: boolean; maxVerify: number; windows: readonly SearchWindow[] },
): CandidateSelection {
  const refMs = c.reference.getTime();
  const earlier = candidates
    .filter((p): p is SocialPost & { posted_at: string } => p.posted_at !== null && Date.parse(p.posted_at) < refMs)
    .sort(compareByTime);
  const comparable = earlier.filter((p) => (c.hasImage ? p.media.length > 0 : p.text.trim().length > 0));
  const windowOf = (p: { posted_at: string }) => {
    const i = c.windows.findIndex((w) => Date.parse(p.posted_at) >= Date.parse(w.start));
    return i < 0 ? c.windows.length : i;
  };
  // `comparable` is in time order and the sort is stable, so equal ranks stay earliest first.
  const byRank = comparable.map((post) => ({ post, window: windowOf(post) })).sort((a, b) => (a.post.rank ?? Infinity) - (b.post.rank ?? Infinity) || 0);
  const taken = new Map<number, number>();
  const ranked = byRank
    .map((s) => {
      const turn = taken.get(s.window) ?? 0;
      taken.set(s.window, turn + 1);
      return { ...s, turn };
    })
    .sort((a, b) => a.turn - b.turn || a.window - b.window)
    .map((s) => s.post);
  return {
    earlier,
    comparable,
    toCompare: comparable.length <= c.maxVerify ? comparable : ranked.slice(0, c.maxVerify),
    overLimit: comparable.length <= c.maxVerify ? [] : ranked.slice(c.maxVerify),
    uncomparable: { count: earlier.length - comparable.length, missing: c.hasImage ? "image" : "text" },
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
 * The verify step: every photo of each candidate goes to the matcher under its own time limit, until one is
 * confirmed (or the exact text check runs, for a text input). Every candidate becomes a copy row; one the matcher
 * never answered for is `not_checked`, never a rejection.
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
      const media = v.image ? comparableMedia(p, limits.photosPerCandidate) : [];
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
        media_url: media[0]?.url ?? null,
        url: p.url,
      };
      run.rowStarted(`copy.${copyId}`, `Comparing ${p.url}`, candidate);
      const { match, skip, imageNote, mediaUrl } = await judge(run, v, p, media, signal);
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
        media_url: mediaUrl,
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

/** The post's photos, or its first media item (a video's still) when it has none. */
function comparableMedia(p: SocialPost, most: number): { url: string }[] {
  const photos = p.media.filter((m) => m.type === "photo");
  return photos.length > 0 ? photos.slice(0, most) : p.media.slice(0, 1);
}

interface Verdict {
  match: MatchEvidence;
  skip: Unchecked | null;
  imageNote: string | null;
  /** The photo the verdict is about: the confirmed one, else the closest one. */
  mediaUrl: string | null;
}

async function judge(
  run: TraceRun,
  v: { image: ImageRef | null; caption: string | null },
  p: SocialPost,
  media: readonly { url: string }[],
  signal: AbortSignal,
): Promise<Verdict> {
  if (v.image && media.length > 0) {
    let closest: Verdict | null = null;
    let skipped: Verdict | null = null;
    for (const m of media) {
      const verdict = await judgePhoto(run, v.image, m.url, signal);
      if (verdict.match.verified) return verdict;
      if (verdict.skip) skipped ??= verdict;
      else if (!closest || (verdict.match.inliers ?? 0) > (closest.match.inliers ?? 0)) closest = verdict;
    }
    // With one photo unchecked the post was not ruled out, whatever the others showed.
    return skipped ?? closest!;
  }
  if (signal.aborted) {
    const skip = uncheckedFrom(signal.reason, signal, run.limits.verifyTimeoutMs);
    return { match: notCompared(skip.detail), skip, imageNote: null, mediaUrl: null };
  }
  const verified = v.caption ? quoteAppearsIn(v.caption, p.text) : false;
  return {
    imageNote: null,
    mediaUrl: null,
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

/** Compares the viral image with one photo, under the per-photo time limit. */
async function judgePhoto(run: TraceRun, viral: ImageRef, url: string, signal: AbortSignal): Promise<Verdict> {
  const { verifyTimeoutMs } = run.limits;
  const unchecked = (skip: Unchecked): Verdict => ({ match: notCompared(skip.detail), skip, imageNote: null, mediaUrl: url });
  if (signal.aborted) return unchecked(uncheckedFrom(signal.reason, signal, verifyTimeoutMs));
  if (run.fetchImage && !viral.bytes) {
    return unchecked({ kind: "image_unreadable", detail: "Not compared: the viral image could not be downloaded" });
  }
  const limit = AbortSignal.any([signal, AbortSignal.timeout(verifyTimeoutMs)]);
  try {
    const candidate = await loadCandidate(run, url, limit);
    const answer = MatcherEvidence.safeParse(await abortable(run.opts.verifyMatch(viral, candidate, limit), limit));
    if (answer.success) return { match: answer.data, skip: null, imageNote: candidate.note ?? null, mediaUrl: url };
    return unchecked({ kind: "matcher_error", detail: "Not compared: the matcher answered in a shape core does not accept" });
  } catch (err) {
    return unchecked(uncheckedFrom(err, signal, verifyTimeoutMs));
  }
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
