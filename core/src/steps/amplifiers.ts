import { AdapterCallError } from "../adapter.ts";
import type { SearchWindow } from "../dates.ts";
import type { SocialPost } from "../posts.ts";
import { NETUID, type Amplifiers, type CallRecord, type RowState } from "../schema.ts";
import { mapPool, reasonFor, type TraceRun } from "./run.ts";
import type { WindowCount } from "./search.ts";

const SPREAD_DAYS = 3;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export interface SpreadWindow {
  start: string;
  end: string;
}

/**
 * From the viral post's time through three days after it (or now, if sooner). Posters before the viral post
 * are candidates for the origin, not amplifiers, so they are never in this window. Null under an hour.
 */
export function spreadWindowFor(reference: Date, now: Date): SpreadWindow | null {
  const endMs = Math.min(now.getTime(), reference.getTime() + SPREAD_DAYS * DAY_MS);
  if (endMs - reference.getTime() < HOUR_MS) return null;
  const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
  return { start: iso(reference.getTime()), end: iso(endMs) };
}

export interface AmplifierPlan {
  query: string | null;
  hasImage: boolean;
  /** False when the viral post's time is unknown (an upload or text with no posted_at): there is no "after" to search. */
  postedAtKnown: boolean;
  spreadWindow: SpreadWindow | null;
  viralAuthor: string | null;
  viralKeys: ReadonlySet<string>;
}

export interface AmplifierOutcome {
  state: RowState;
  reason: string | null;
  call_id: string | null;
  raw_response_url: string | null;
  related_call_ids: string[];
  accounts: Amplifiers["accounts"];
  /** Unique posts in the spread window, or null when it was not searched. */
  spreadCount: number | null;
}

/**
 * The amplifiers step: one Desearch search over the spread window, then a recent-posts sample for the
 * largest accounts. It does not wait for any trace window. Matches are by text query only; their images
 * are not compared, and the row says so (`images_verified: false`).
 */
export async function runAmplifiers(
  run: TraceRun,
  a: AmplifierPlan,
): Promise<AmplifierOutcome> {
  run.rowStarted("amplifiers", "Who is spreading it");
  return run.runStep("amplifiers", (signal) => sampleSpread(run, a, signal));
}

async function sampleSpread(
  run: TraceRun,
  a: AmplifierPlan,
  signal: AbortSignal,
): Promise<AmplifierOutcome> {
  const { desearch } = run.adapters;
  const empty = { call_id: null, raw_response_url: null, related_call_ids: [], accounts: [], spreadCount: null };
  if (!a.query) return { ...empty, state: "not_checked", reason: "Nothing could be searched: there were no queries" };
  if (!a.postedAtKnown) {
    return { ...empty, state: "not_applicable", reason: "The post's time is not known, so there is no window after it to measure spread in" };
  }
  if (!a.spreadWindow) {
    return { ...empty, state: "not_applicable", reason: "The viral post is less than an hour old, so there is no spread to measure yet" };
  }
  if (!desearch) {
    return { ...empty, state: "not_checked", reason: "Desearch (SN22) is not configured, and it is the only source searched for spread" };
  }
  const ctx = run.ctxFor(signal);
  let posts: SocialPost[];
  let searchCall: CallRecord;
  try {
    const res = await desearch.searchX(ctx, {
      query: a.query,
      start_date: a.spreadWindow.start,
      end_date: a.spreadWindow.end,
      sort: "Top",
      is_image: a.hasImage,
    });
    posts = res.posts;
    searchCall = res.result.call;
  } catch (err) {
    const call = err instanceof AdapterCallError ? err.call : null;
    return { ...empty, call_id: call?.call_id ?? null, raw_response_url: call?.raw_response_url ?? null, state: "not_checked", reason: reasonFor(err) };
  }

  const fromMs = Date.parse(a.spreadWindow.start);
  const toMs = Date.parse(a.spreadWindow.end);
  const viralAuthor = a.viralAuthor?.toLowerCase() ?? null;
  const inWindow = posts.filter((p) => {
    if (a.viralKeys.has(`${p.platform}:${p.id}`) || a.viralKeys.has(p.url)) return false;
    const t = p.posted_at ? Date.parse(p.posted_at) : Number.NaN;
    return t >= fromMs && t <= toMs;
  });
  const byAuthor = new Map<string, { posts: SocialPost[]; followers: number | null }>();
  for (const p of inWindow) {
    if (p.platform !== "x" || !p.author || p.author.toLowerCase() === viralAuthor) continue;
    const entry = byAuthor.get(p.author) ?? { posts: [], followers: null };
    if (!entry.posts.some((q) => q.id === p.id)) entry.posts.push(p);
    if (p.author_followers !== null) entry.followers = Math.max(entry.followers ?? 0, p.author_followers);
    byAuthor.set(p.author, entry);
  }
  const ranked = [...byAuthor.entries()]
    .sort(([a1, x], [b1, y]) => (y.followers ?? -1) - (x.followers ?? -1) || y.posts.length - x.posts.length || (a1 < b1 ? -1 : 1))
    .slice(0, run.limits.amplifierAccounts);

  const accounts = await mapPool(ranked, 2, async ([username, entry]) => {
    let callId = searchCall.call_id;
    let rawUrl = searchCall.raw_response_url ?? "";
    let followers = entry.followers;
    let sampled: number | null = null;
    try {
      const res = await desearch.userPosts(ctx, username);
      callId = res.result.call.call_id;
      rawUrl = res.result.call.raw_response_url ?? rawUrl;
      followers = res.followers ?? followers;
      sampled = res.posts.length;
    } catch (err) {
      run.note(`Could not sample @${username}'s recent posts: ${reasonFor(err)}.`);
    }
    return {
      platform: "x" as const,
      username,
      followers,
      matching_posts: entry.posts.length,
      recent_posts_sampled: sampled,
      call_id: callId,
      raw_response_url: rawUrl,
    };
  });

  const spanMs = toMs - fromMs;
  const span =
    spanMs >= SPREAD_DAYS * DAY_MS - 1000 ? `in the ${SPREAD_DAYS} days after the viral post` : `in the ${Math.floor(spanMs / HOUR_MS)} hours since the viral post`;
  const base = {
    call_id: searchCall.call_id,
    raw_response_url: searchCall.raw_response_url,
    related_call_ids: accounts.map((acc) => acc.call_id).filter((id) => id !== searchCall.call_id),
    accounts,
    spreadCount: new Set(inWindow.map((p) => p.id)).size,
  };
  if (accounts.length === 0) return { ...base, state: "none_found", reason: `No other account posted matching text ${span}` };
  return { ...base, state: "result", reason: null };
}

/** The amplifiers row: the outcome plus the mention curve (backward windows, oldest first, then the spread window). */
export function amplifiersRow(
  outcome: AmplifierOutcome,
  spreadWindow: SpreadWindow | null,
  windows: readonly SearchWindow[],
  windowCounts: readonly WindowCount[],
): Amplifiers {
  const mentionCurve = windows
    .map((w, i) => {
      const wc = windowCounts[i]!;
      return { start: w.start, end: w.end, x: wc.xOk ? wc.x.size : null, reddit: wc.redditOk ? wc.reddit.size : null };
    })
    .reverse();
  if (spreadWindow) mentionCurve.push({ start: spreadWindow.start, end: spreadWindow.end, x: outcome.spreadCount, reddit: null });
  return {
    platform: "x",
    subnet: "desearch",
    netuid: NETUID.desearch,
    call_id: outcome.call_id,
    raw_response_url: outcome.raw_response_url,
    related_call_ids: outcome.related_call_ids,
    state: outcome.state,
    reason: outcome.reason,
    window: spreadWindow,
    images_verified: false,
    accounts: outcome.accounts,
    mention_curve: mentionCurve,
  };
}
