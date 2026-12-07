import { createHash, randomBytes } from "node:crypto";
import { abortReasonText, AdapterCallError, type CallContext } from "./adapter.ts";
import type { ChutesAdapter } from "./adapters/chutes.ts";
import type { DataUniverseAdapter } from "./adapters/dataUniverse.ts";
import type { DesearchAdapter } from "./adapters/desearch.ts";
import { ITS_AI_MIN_CHARS, type ItsAiAdapter } from "./adapters/itsAi.ts";
import { CallBudget, type BudgetCaps } from "./budget.ts";
import { buildWindows, compareByTime, DEFAULT_WINDOW_STEPS_DAYS, parseTimestamp, selectEarliestVerified } from "./dates.ts";
import type { TraceEvent, TraceEventHandler } from "./events.ts";
import { keywordQueries } from "./keywords.ts";
import type { ImageRef, SocialPost, WebResult } from "./posts.ts";
import { quoteAppearsIn } from "./quoteCheck.ts";
import type { RawStore } from "./rawStore.ts";
import {
  MatcherEvidence,
  NETUID,
  NOT_COVERED,
  RECEIPT_SCHEMA_VERSION,
  Receipt,
  type Amplifiers,
  type CallRecord,
  type Copy,
  type Describe,
  type Drift,
  type Headwater,
  type MatchEvidence,
  type Platform,
  type ReceiptInput,
  type RowState,
  type Searched,
  type SubnetName,
  type TextCheck,
  type ViralPost,
} from "./schema.ts";

/** The matcher's answer: structurally `MatchEvidence` from matcher/src/verify.ts. Core validates it before use. */
export interface MatcherAnswer {
  method: string;
  phash_distance: number;
  dhash_distance: number;
  inliers: number;
  inlier_ratio: number;
  verified: boolean;
  reason: string;
}

/**
 * Compares the viral image with one candidate. Must be deterministic for the same pair of images.
 * Throwing means "could not check" (the matcher's ImageInputError, no matcher, a crash), never "not a copy".
 * `signal` fires at the per-candidate limit or the verify deadline; core stops waiting either way.
 */
export type VerifyMatch = (viral: ImageRef, candidate: ImageRef, signal: AbortSignal) => Promise<MatcherAnswer>;

export type TraceInput =
  | { kind: "x_url"; url: string }
  | { kind: "reddit_url"; url: string }
  | { kind: "image_upload"; bytes: Uint8Array; mime: string; filename?: string; caption?: string; posted_at?: string }
  | { kind: "image_url"; url: string; caption?: string; posted_at?: string }
  | { kind: "text"; text: string; posted_at?: string };

export interface TraceAdapters {
  /** Null means not configured; its rows say so instead of failing the receipt. */
  desearch: DesearchAdapter | null;
  dataUniverse: DataUniverseAdapter | null;
  chutes: ChutesAdapter | null;
  /** Null unless It's AI is explicitly enabled. */
  itsAi: ItsAiAdapter | null;
}

export type StepName = "ingest" | "describe" | "trace" | "amplifiers" | "verify" | "drift" | "text_check";

export const DEFAULT_STEP_TIMEOUTS_MS: Record<StepName, number> = {
  ingest: 25_000,
  describe: 35_000,
  trace: 45_000,
  amplifiers: 30_000,
  verify: 40_000,
  drift: 30_000,
  text_check: 35_000,
};

export interface TraceLimits {
  /** Desearch X queries per window (each is one billed page). */
  xQueriesPerWindow: number;
  webQueries: number;
  /** Data Universe `limit` per call. */
  duLimit: number;
  /** Most candidates handed to verifyMatch, earliest first. */
  maxVerify: number;
  verifyConcurrency: number;
  /** Per-candidate limit on one verifyMatch call (two downloads plus ORB). */
  verifyTimeoutMs: number;
  /** Desearch searches in flight at once (its free tier allows 20 X searches a minute). */
  desearchConcurrency: number;
  /** Data Universe calls in flight at once. Each takes about 30 s by design, so all windows run together. */
  dataUniverseConcurrency: number;
  amplifierAccounts: number;
}

export const DEFAULT_LIMITS: TraceLimits = {
  xQueriesPerWindow: 2,
  webQueries: 2,
  duLimit: 50,
  maxVerify: 30,
  verifyConcurrency: 4,
  verifyTimeoutMs: 12_000,
  desearchConcurrency: 4,
  dataUniverseConcurrency: 10,
  amplifierAccounts: 3,
};

export interface TraceOptions {
  adapters: TraceAdapters;
  verifyMatch: VerifyMatch;
  rawStore: RawStore;
  onEvent?: TraceEventHandler;
  budget?: Partial<BudgetCaps>;
  windowStepsDays?: readonly number[];
  limits?: Partial<TraceLimits>;
  stepTimeoutsMs?: Partial<Record<StepName, number>>;
  /** Fetches image bytes for a URL. Without it, Chutes and the matcher receive the URL itself. */
  fetchImage?: (url: string, signal: AbortSignal) => Promise<ImageRef>;
  /** Shown on the text-check row when It's AI is off. */
  itsAiOffReason?: string;
  /**
   * Cancels the trace (client gone, overall deadline). Calls in flight stop, nothing new is sent, and the
   * receipt still comes back with the unfinished rows marked not_checked.
   */
  signal?: AbortSignal;
  now?: () => Date;
  receiptId?: string;
}

const SUBNET_LABEL: Record<SubnetName, string> = {
  desearch: "Desearch (SN22)",
  data_universe: "Data Universe (SN13)",
  chutes: "Chutes (SN64)",
  its_ai: "It's AI (SN32)",
  local: "Headwater (local)",
};

const CANCELLED = "the trace was cancelled by the caller";

const ITS_AI_OFF_REASON = "It's AI (SN32) is off: its API needs an Enterprise plan, which this build has not adopted";

export function reasonFor(err: unknown): string {
  if (err instanceof AdapterCallError) {
    const name = SUBNET_LABEL[err.subnet];
    switch (err.kind) {
      case "timeout":
        return `${name} did not answer in time`;
      case "payment_required":
        return `${name} account is out of credits`;
      case "rate_limited":
        return `${name} rate limit reached`;
      case "http":
        return `${name} returned an error${err.call?.http_status ? ` (HTTP ${err.call.http_status})` : ""}`;
      case "network":
        return `Could not reach ${name}`;
      case "schema":
        return `${name} answered in a shape that did not match its documentation`;
      case "fixture_missing":
        return `No recorded fixture for this ${name} call`;
      case "budget":
        return `This receipt's call budget for ${name} was spent`;
      case "disabled":
        return `${name} is off`;
      case "not_sent":
        return `${name} call was ${err.message}`;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

async function mapPool<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

const X_STATUS = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i;
const REDDIT_POST = /^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\/[^/]+\/comments\/([a-z0-9]+)/i;
const SPREAD_DAYS = 3;
// X launched in March 2006; URL lookups use the whole history as their window.
const X_EPOCH = "2006-03-21T00:00:00Z";

interface SourceStats {
  subnet: SubnetName;
  platform: Platform;
  endpoint: string;
  /** Requests actually sent. */
  calls: number;
  failed: number;
  /** Planned requests never sent (step deadline, cancel, budget). */
  notSent: number;
  firstError: string | null;
  configured: boolean;
}

function sourceOutcome(s: SourceStats): { state: RowState; reason: string | null } {
  if (!s.configured) return { state: "not_applicable", reason: `${SUBNET_LABEL[s.subnet]} is not configured` };
  if (s.calls === 0 && s.notSent > 0) return { state: "not_checked", reason: s.firstError };
  if (s.calls === 0) return { state: "not_checked", reason: "No queries to send" };
  if (s.failed === s.calls) return { state: "not_checked", reason: s.firstError };
  return { state: "result", reason: null };
}

type UncheckedKind = "cancelled" | "matcher_unavailable" | "verify_deadline" | "candidate_timeout" | "image_unreadable" | "matcher_error";

/** Why a candidate got no verdict. Only the matcher returning `verified: false` means "not a copy". */
function uncheckedFrom(err: unknown, stepSignal: AbortSignal, perCandidateMs: number): { kind: UncheckedKind; detail: string } {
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

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "the 365-day window", "the 180-day and 365-day windows". */
function windowList(ws: readonly { label: string }[]): string {
  const names = ws.map((w) => w.label.replace(/d$/, "-day"));
  const joined = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `the ${joined} window${names.length === 1 ? "" : "s"}`;
}

function uncheckedSummary(
  unchecked: readonly { kind: UncheckedKind }[],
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
  if (errors > 0) parts.push(`${plural(errors, "matcher error")}`);
  if (overLimit > 0) parts.push(`${overLimit} beyond the per-receipt limit of ${limits.maxVerify}`);
  return parts.join(", ");
}

/** For an honest negative: which platforms were missing from which windows, or null when every one answered. */
function platformGaps(
  windows: readonly { label: string }[],
  counts: readonly { xOk: boolean; redditOk: boolean }[],
  xConfigured: boolean,
  redditConfigured: boolean,
): string | null {
  const gaps: string[] = [];
  for (const [platform, configured, ok] of [
    ["X", xConfigured, (i: number) => counts[i]!.xOk],
    ["Reddit", redditConfigured, (i: number) => counts[i]!.redditOk],
  ] as const) {
    const missing = windows.filter((_, i) => !ok(i));
    if (!configured || missing.length === windows.length) gaps.push(`${platform} was not searched`);
    else if (missing.length > 0) gaps.push(`${platform} was not searched in ${windowList(missing)}`);
  }
  return gaps.length > 0 ? `${gaps.join("; ")}.` : null;
}

interface AmplifierRun {
  ctx: CallContext;
  desearch: DesearchAdapter | null;
  query: string | null;
  hasImage: boolean;
  spreadWindow: { start: string; end: string } | null;
  viralAuthor: string | null;
  viralKeys: Set<string>;
  accountsLimit: number;
  note: (text: string) => void;
}

interface AmplifierOutcome {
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
 * One Desearch search over [viral post, +3 days], then a recent-posts sample for the largest accounts.
 * Matches are by text query only; their images are not compared, and the row says so (`images_verified: false`).
 */
async function runAmplifiers(a: AmplifierRun): Promise<AmplifierOutcome> {
  const empty = { call_id: null, raw_response_url: null, related_call_ids: [], accounts: [], spreadCount: null };
  if (!a.spreadWindow) {
    return { ...empty, state: "not_applicable", reason: "The viral post is less than an hour old, so there is no spread to measure yet" };
  }
  if (!a.query) return { ...empty, state: "not_checked", reason: "Nothing could be searched: there were no queries" };
  if (!a.desearch) {
    return { ...empty, state: "not_checked", reason: "Desearch (SN22) is not configured, and it is the only source searched for spread" };
  }
  const desearch = a.desearch;
  let posts: SocialPost[];
  let searchCall: CallRecord;
  try {
    const res = await desearch.searchX(a.ctx, {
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
    .slice(0, a.accountsLimit);

  const accounts = await mapPool(ranked, 2, async ([username, entry]) => {
    let callId = searchCall.call_id;
    let rawUrl = searchCall.raw_response_url ?? "";
    let followers = entry.followers;
    let sampled: number | null = null;
    try {
      const res = await desearch.userPosts(a.ctx, username);
      callId = res.result.call.call_id;
      rawUrl = res.result.call.raw_response_url ?? rawUrl;
      followers = res.followers ?? followers;
      sampled = res.posts.length;
    } catch (err) {
      a.note(`Could not sample @${username}'s recent posts: ${reasonFor(err)}.`);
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

  const spanMs = toMs - Date.parse(a.spreadWindow.start);
  const span =
    spanMs >= SPREAD_DAYS * 86_400_000 - 1000
      ? `in the ${SPREAD_DAYS} days after the viral post`
      : `in the ${Math.floor(spanMs / 3_600_000)} hours since the viral post`;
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

function toReceiptInput(input: TraceInput): ReceiptInput {
  switch (input.kind) {
    case "x_url":
    case "reddit_url":
    case "image_url":
      return { kind: input.kind, url: input.url };
    case "image_upload":
      return {
        kind: "image_upload",
        sha256: createHash("sha256").update(input.bytes).digest("hex"),
        mime: input.mime,
        byte_length: input.bytes.byteLength,
        filename: input.filename ?? null,
      };
    case "text":
      return { kind: "text", text: input.text };
  }
}

interface IngestResult {
  viral: ViralPost;
  image: ImageRef | null;
  caption: string | null;
  reference: Date;
  viralKeys: Set<string>;
}

/**
 * Runs one receipt: Ingest → Describe → (Trace ∥ Amplifiers) → Verify → (Drift ∥ Text check) → Compose.
 * Never throws for a subnet failure: every failure becomes an honest row state. It throws only
 * if the composed receipt fails schema validation, which is a bug.
 */
export async function traceReceipt(input: TraceInput, opts: TraceOptions): Promise<Receipt> {
  const now = opts.now ?? (() => new Date());
  const limits: TraceLimits = { ...DEFAULT_LIMITS, ...opts.limits };
  const stepTimeouts = { ...DEFAULT_STEP_TIMEOUTS_MS, ...opts.stepTimeoutsMs };
  const { desearch, dataUniverse, chutes, itsAi } = opts.adapters;
  const receiptId = opts.receiptId ?? `rcpt_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const createdAt = now();
  const t0 = performance.now();
  const calls: CallRecord[] = [];
  const notes: string[] = [];
  const steps: { step: string; started_at: string; duration_ms: number }[] = [];
  let seq = 0;

  const emit = (event: TraceEvent) => {
    try {
      opts.onEvent?.(event);
    } catch {
      // A broken listener must not break the receipt.
    }
  };
  const at = () => now().toISOString();
  const note = (text: string) => {
    if (!notes.includes(text)) {
      notes.push(text);
      emit({ type: "note", text, at: at() });
    }
  };
  const rowStarted = (row: string, label: string) => emit({ type: "row_started", row, label, at: at() });
  const rowResult = (row: string, state: RowState, reason: string | null, callIds: string[], data?: unknown) =>
    emit({ type: "row_result", row, state, reason, call_ids: callIds, data, at: at() });

  const ctxFor = (signal: AbortSignal): CallContext => ({
    receiptId,
    rawStore: opts.rawStore,
    budget,
    newCallId: (subnet) => `c${String(++seq).padStart(3, "0")}_${subnet}`,
    onCall: (call) => {
      calls.push(call);
      emit({ type: "call_recorded", call });
    },
    signal,
    now,
  });
  const budget = new CallBudget(opts.budget);

  async function runStep<T>(name: StepName, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`the ${name} step deadline (${stepTimeouts[name]} ms) passed`)), stepTimeouts[name]);
    const cancel = () => ac.abort(new Error(CANCELLED));
    if (opts.signal?.aborted) cancel();
    else opts.signal?.addEventListener("abort", cancel, { once: true });
    const started = now();
    const s0 = performance.now();
    try {
      return await fn(ac.signal);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", cancel);
      steps.push({ step: name, started_at: started.toISOString(), duration_ms: Math.round(performance.now() - s0) });
    }
  }

  /** Local work (hashing an upload, reading pasted text) gets a call record too, so its row links a raw document. */
  async function recordLocal(endpoint: string, payload: unknown): Promise<CallRecord> {
    const callId = `c${String(++seq).padStart(3, "0")}_local`;
    const started = now();
    const { url } = await opts.rawStore.put({
      call_id: callId,
      receipt_id: receiptId,
      subnet: "local",
      netuid: null,
      mode: "local",
      fixture_source: null,
      recorded_at: started.toISOString(),
      request: { method: "LOCAL", url: endpoint, headers: {}, body: null },
      response: { status: null, headers: {}, body: payload },
      error: null,
      redactions: [],
    });
    const call: CallRecord = {
      call_id: callId,
      subnet: "local",
      netuid: null,
      endpoint,
      request: { method: "LOCAL", url: endpoint, headers: {}, body: null },
      http_status: null,
      outcome: "ok",
      attempts: 1,
      started_at: started.toISOString(),
      duration_ms: 0,
      cost_usd: null,
      cost_source: null,
      mode: "local",
      fixture_source: null,
      fixture_kind: null,
      raw_response_url: url,
      error: null,
    };
    calls.push(call);
    emit({ type: "call_recorded", call });
    return call;
  }

  const receiptInput = toReceiptInput(input);
  emit({ type: "receipt_started", receipt_id: receiptId, input: receiptInput, at: at() });
  rowStarted("viral_post", "Reading the post");
  const ingest = await runStep("ingest", async (signal): Promise<IngestResult> => {
    const ctx = ctxFor(signal);
    const blankViral = (
      platform: Platform,
      subnet: SubnetName,
      state: RowState,
      reason: string,
      url: string | null,
      call: CallRecord | null,
    ): ViralPost => ({
      platform,
      subnet,
      netuid: NETUID[subnet],
      call_id: call?.call_id ?? null,
      raw_response_url: call?.raw_response_url ?? null,
      related_call_ids: [],
      state,
      reason,
      url,
      author: null,
      posted_at: null,
      caption: null,
      media_url: null,
    });
    const fromPost = (post: SocialPost, related: string[]): ViralPost => ({
      platform: post.platform,
      subnet: post.subnet,
      netuid: NETUID[post.subnet],
      call_id: post.call_id,
      raw_response_url: post.raw_response_url,
      related_call_ids: related,
      state: "result",
      reason: null,
      url: post.url,
      author: post.author,
      posted_at: post.posted_at,
      caption: post.text,
      media_url: post.media[0]?.url ?? null,
    });
    const keysOf = (post: SocialPost) => new Set([`${post.platform}:${post.id}`, post.url]);
    const imageFromPost = async (post: SocialPost): Promise<ImageRef | null> => {
      const media = post.media[0];
      if (!media) return null;
      if (!opts.fetchImage) return { url: media.url };
      try {
        return { url: media.url, ...(await opts.fetchImage(media.url, signal)) };
      } catch (err) {
        note(`Could not download the post's image (${reasonFor(err)}); the image URL is used instead.`);
        return { url: media.url };
      }
    };

    switch (input.kind) {
      case "x_url": {
        if (!X_STATUS.test(input.url)) {
          const call = await recordLocal("local:parse-url", { url: input.url, error: "not an X post link" });
          return {
            viral: blankViral("x", "local", "not_applicable", "This is not a link to an X post", input.url, call),
            image: null,
            caption: null,
            reference: now(),
            viralKeys: new Set([input.url]),
          };
        }
        const failures: string[] = [];
        const related: string[] = [];
        let post: SocialPost | undefined;
        if (desearch) {
          try {
            const { posts, result } = await desearch.fetchUrls(ctx, [input.url]);
            related.push(result.call.call_id);
            post = posts[0];
            if (!post) failures.push("Desearch (SN22) could not read this post (deleted, private or not indexed)");
          } catch (err) {
            if (err instanceof AdapterCallError && err.call) related.push(err.call.call_id);
            failures.push(reasonFor(err));
          }
        } else failures.push("Desearch (SN22) is not configured");
        if (!post && dataUniverse) {
          try {
            const { posts, result } = await dataUniverse.xByUrl(ctx, input.url, { start_date: X_EPOCH, end_date: now().toISOString() });
            related.push(result.call.call_id);
            post = posts[0];
            if (post) note("Desearch could not read the post, so Data Universe (SN13) read it instead.");
            else failures.push("Data Universe (SN13) could not read this post either");
          } catch (err) {
            if (err instanceof AdapterCallError && err.call) related.push(err.call.call_id);
            failures.push(reasonFor(err));
          }
        }
        if (!post) {
          const last = calls.find((c) => c.call_id === related[related.length - 1]) ?? null;
          const state: RowState = last && last.outcome === "ok" ? "none_found" : "not_checked";
          return {
            viral: { ...blankViral("x", last?.subnet ?? "desearch", state, failures.join("; "), input.url, last), related_call_ids: related },
            image: null,
            caption: null,
            reference: now(),
            viralKeys: new Set([input.url]),
          };
        }
        const reference = post.posted_at ? new Date(post.posted_at) : now();
        return {
          viral: fromPost(post, related.filter((id) => id !== post.call_id)),
          image: await imageFromPost(post),
          caption: post.text,
          reference,
          viralKeys: keysOf(post),
        };
      }
      case "reddit_url": {
        const redditId = REDDIT_POST.exec(input.url)?.[1];
        if (!redditId) {
          const call = await recordLocal("local:parse-url", { url: input.url, error: "not a Reddit post link" });
          return {
            viral: blankViral("reddit", "local", "not_applicable", "This is not a link to a Reddit post", input.url, call),
            image: null,
            caption: null,
            reference: now(),
            viralKeys: new Set([input.url]),
          };
        }
        if (!desearch) {
          return {
            viral: blankViral("reddit", "desearch", "not_checked", "Desearch (SN22) is not configured, and it is the only source that reads a Reddit link", input.url, null),
            image: null,
            caption: null,
            reference: now(),
            viralKeys: new Set([input.url]),
          };
        }
        try {
          const { post } = await desearch.redditPost(ctx, { id: redditId, url: input.url });
          return {
            viral: fromPost(post, []),
            image: await imageFromPost(post),
            caption: post.text,
            reference: post.posted_at ? new Date(post.posted_at) : now(),
            viralKeys: keysOf(post),
          };
        } catch (err) {
          const call = err instanceof AdapterCallError ? err.call : null;
          return {
            viral: blankViral("reddit", "desearch", "not_checked", reasonFor(err), input.url, call),
            image: null,
            caption: null,
            reference: now(),
            viralKeys: new Set([input.url]),
          };
        }
      }
      case "image_upload": {
        const sha256 = createHash("sha256").update(input.bytes).digest("hex");
        const posted = parseTimestamp(input.posted_at);
        const call = await recordLocal("local:upload", {
          sha256,
          mime: input.mime,
          byte_length: input.bytes.byteLength,
          filename: input.filename ?? null,
          caption: input.caption ?? null,
        });
        return {
          viral: {
            ...blankViral("upload", "local", "result", "", null, call),
            reason: null,
            posted_at: posted,
            caption: input.caption ?? null,
          },
          image: { bytes: input.bytes, mime: input.mime, sha256 },
          caption: input.caption ?? null,
          reference: posted ? new Date(posted) : now(),
          viralKeys: new Set([sha256]),
        };
      }
      case "image_url": {
        let image: ImageRef = { url: input.url };
        if (opts.fetchImage) {
          try {
            image = { url: input.url, ...(await opts.fetchImage(input.url, signal)) };
          } catch (err) {
            note(`Could not download the image (${reasonFor(err)}); the URL is passed on instead.`);
          }
        }
        const posted = parseTimestamp(input.posted_at);
        const call = await recordLocal("local:image-url", {
          url: input.url,
          sha256: image.sha256 ?? null,
          byte_length: image.bytes?.byteLength ?? null,
        });
        return {
          viral: {
            ...blankViral("web", "local", "result", "", input.url, call),
            reason: null,
            posted_at: posted,
            caption: input.caption ?? null,
            media_url: input.url,
          },
          image,
          caption: input.caption ?? null,
          reference: posted ? new Date(posted) : now(),
          viralKeys: new Set([input.url]),
        };
      }
      case "text": {
        const posted = parseTimestamp(input.posted_at);
        const call = await recordLocal("local:text", { chars: input.text.length });
        return {
          viral: { ...blankViral("text", "local", "result", "", null, call), reason: null, posted_at: posted, caption: input.text },
          image: null,
          caption: input.text,
          reference: posted ? new Date(posted) : now(),
          viralKeys: new Set(),
        };
      }
    }
  });
  const { viral, image, caption, reference } = ingest;
  rowResult("viral_post", viral.state, viral.reason, viral.call_id ? [viral.call_id] : [], viral);

  const hasSubject = Boolean(image) || Boolean(caption?.trim());
  const windows = buildWindows(reference, opts.windowStepsDays ?? DEFAULT_WINDOW_STEPS_DAYS);

  rowStarted("describe", "Reading the image");
  let chutesFailed = !chutes;
  const describe = await runStep("describe", async (signal): Promise<Describe> => {
    const base = {
      platform: null,
      subnet: "chutes" as const,
      netuid: NETUID.chutes,
      related_call_ids: [],
      model: chutes?.models.describe ?? null,
      ocr_text: null,
      scene: null,
      entities: [],
    };
    const fallback = (state: RowState, reason: string, call: CallRecord | null): Describe => {
      const queries = caption ? keywordQueries(caption) : [];
      return {
        ...base,
        call_id: call?.call_id ?? null,
        raw_response_url: call?.raw_response_url ?? null,
        state,
        reason,
        queries,
        query_source: queries.length > 0 ? "caption_keywords" : "none",
      };
    };
    if (!hasSubject) return fallback("not_applicable", "There is no image or caption to read", null);
    if (!chutes) return fallback("not_checked", "Chutes (SN64) is not configured", null);
    try {
      const result = await chutes.describe(ctxFor(signal), { image, caption });
      return {
        ...base,
        call_id: result.call.call_id,
        raw_response_url: result.call.raw_response_url,
        state: "result",
        reason: null,
        ocr_text: result.data.ocr_text,
        scene: result.data.scene,
        entities: result.data.entities,
        queries: result.data.queries,
        query_source: "chutes",
      };
    } catch (err) {
      chutesFailed = true;
      return fallback("not_checked", reasonFor(err), err instanceof AdapterCallError ? err.call : null);
    }
  });
  if (describe.state === "not_checked" && hasSubject) {
    note(
      describe.query_source === "caption_keywords"
        ? `${describe.reason}. Search queries were built from caption keywords alone, and caption drift is skipped.`
        : `${describe.reason}. There is no caption to build queries from, so nothing could be searched.`,
    );
  }
  rowResult("describe", describe.state, describe.reason, describe.call_id ? [describe.call_id] : [], describe);

  const queryTerms = describe.queries;
  const queryStrings = queryTerms.map((q) => q.join(" "));

  const stats = new Map<string, SourceStats>();
  const stat = (subnet: SubnetName, platform: Platform, endpoint: string, configured: boolean) => {
    const key = `${subnet}|${platform}|${endpoint}`;
    let s = stats.get(key);
    if (!s) {
      s = { subnet, platform, endpoint, calls: 0, failed: 0, notSent: 0, firstError: null, configured };
      stats.set(key, s);
    }
    return s;
  };
  stat("desearch", "x", "GET /twitter", Boolean(desearch));
  stat("desearch", "web", "GET /web", Boolean(desearch));
  stat("data_universe", "x", "POST OnDemandData (X)", Boolean(dataUniverse));
  stat("data_universe", "reddit", "POST OnDemandData (Reddit)", Boolean(dataUniverse));

  /** Per window index and platform: unique post ids, and whether any call for it answered. */
  const windowCounts = windows.map(() => ({ x: new Set<string>(), reddit: new Set<string>(), xOk: false, redditOk: false }));

  interface SearchTask {
    row: string;
    label: string;
    windowIndex: number | null;
    pool: "desearch" | "data_universe";
    run: (ctx: CallContext) => Promise<{ posts: SocialPost[]; web?: WebResult[]; callId: string }>;
    stat: SourceStats;
  }
  // Built window by window, newest first. This order is also the merge order, so which subnet a duplicate is credited to is deterministic.
  const tasks: SearchTask[] = [];
  const webTasks: SearchTask[] = [];
  if (queryTerms.length > 0) {
    windows.forEach((w, wi) => {
      if (desearch) {
        queryStrings.slice(0, limits.xQueriesPerWindow).forEach((q, qi) => {
          tasks.push({
            row: `trace.desearch_x.${w.label}.${qi}`,
            label: `X via Desearch, ${w.label} window: ${q}`,
            windowIndex: wi,
            pool: "desearch",
            stat: stat("desearch", "x", "GET /twitter", true),
            run: async (ctx) => {
              const { posts, result } = await desearch.searchX(ctx, {
                query: q,
                start_date: w.start,
                end_date: w.end,
                sort: "Top",
                is_image: Boolean(image),
              });
              return { posts, callId: result.call.call_id };
            },
          });
        });
      }
      if (dataUniverse) {
        const keywords = queryTerms[0]!.slice(0, 3);
        for (const source of ["X", "Reddit"] as const) {
          const platform: Platform = source === "X" ? "x" : "reddit";
          tasks.push({
            row: `trace.du_${platform}.${w.label}`,
            label: `${source} via Data Universe, ${w.label} window: ${keywords.join(" ")}`,
            windowIndex: wi,
            pool: "data_universe",
            stat: stat("data_universe", platform, `POST OnDemandData (${source})`, true),
            run: async (ctx) => {
              const { posts, result } = await dataUniverse.onDemand(ctx, {
                source,
                keywords,
                start_date: w.start,
                end_date: w.end,
                limit: limits.duLimit,
              });
              return { posts, callId: result.call.call_id };
            },
          });
        }
      }
    });
    if (desearch) {
      queryStrings.slice(0, limits.webQueries).forEach((q, qi) => {
        webTasks.push({
          row: `trace.desearch_web.${qi}`,
          label: `Web via Desearch: ${q}`,
          windowIndex: null,
          pool: "desearch",
          stat: stat("desearch", "web", "GET /web", true),
          run: async (ctx) => {
            const { results, result } = await desearch.web(ctx, q);
            return { posts: [], web: results, callId: result.call.call_id };
          },
        });
      });
    }
  }
  const allTasks = [...tasks, ...webTasks];
  const taskResults: ({ posts: SocialPost[]; web: WebResult[] } | null)[] = allTasks.map(() => null);

  const runTask = async (task: SearchTask, ctx: CallContext) => {
    rowStarted(task.row, task.label);
    try {
      const { posts, web, callId } = await task.run(ctx);
      task.stat.calls += 1;
      taskResults[allTasks.indexOf(task)] = { posts, web: web ?? [] };
      if (task.windowIndex !== null) {
        const wc = windowCounts[task.windowIndex]!;
        for (const p of posts) (p.platform === "reddit" ? wc.reddit : wc.x).add(p.id);
        if (task.stat.platform === "reddit") wc.redditOk = true;
        else wc.xOk = true;
      }
      const count = web ? web.length : posts.length;
      rowResult(task.row, count > 0 ? "result" : "none_found", count > 0 ? null : "No matching posts in this window", [callId], {
        count,
      });
    } catch (err) {
      const call = err instanceof AdapterCallError ? err.call : null;
      const reason = reasonFor(err);
      // No call record means no request left (deadline passed, budget spent): skipped work, not a failed call.
      if (call) {
        task.stat.calls += 1;
        task.stat.failed += 1;
      } else task.stat.notSent += 1;
      task.stat.firstError ??= reason;
      rowResult(task.row, "not_checked", reason, call ? [call.call_id] : []);
    }
  };

  // One pool per subnet, so slow Data Universe calls (about 30 s by design) never hold up Desearch.
  // Desearch runs the newest window first, then the web searches, then the older windows.
  const desearchOrder = [...tasks.filter((t) => t.pool === "desearch" && t.windowIndex === 0), ...webTasks, ...tasks.filter((t) => t.pool === "desearch" && t.windowIndex !== 0)];
  const duOrder = tasks.filter((t) => t.pool === "data_universe");
  const traceStep = runStep("trace", async (signal) => {
    const ctx = ctxFor(signal);
    await Promise.all([
      mapPool(desearchOrder, limits.desearchConcurrency, (t) => runTask(t, ctx)),
      mapPool(duOrder, limits.dataUniverseConcurrency, (t) => runTask(t, ctx)),
    ]);
  });

  // Spread: who posted matching text from the viral post's time through three days after it. Earlier
  // posters are candidates for the origin, not amplifiers, so they are never counted here.
  const spreadEndMs = Math.min(now().getTime(), reference.getTime() + SPREAD_DAYS * 86_400_000);
  const spreadWindow =
    spreadEndMs - reference.getTime() >= 3_600_000
      ? { start: windows[0]!.end, end: new Date(Math.floor(spreadEndMs / 1000) * 1000).toISOString().replace(".000Z", "Z") }
      : null;

  rowStarted("amplifiers", "Who is spreading it");
  const amplifierStep = runStep("amplifiers", (signal) =>
    runAmplifiers({
      ctx: ctxFor(signal),
      desearch,
      query: queryStrings[0] ?? null,
      hasImage: Boolean(image),
      spreadWindow,
      viralAuthor: viral.author,
      viralKeys: ingest.viralKeys,
      accountsLimit: limits.amplifierAccounts,
      note,
    }),
  );

  await traceStep;
  const amplifierResult = await amplifierStep;
  const allPosts = taskResults.flatMap((r) => r?.posts ?? []);
  const webResults = taskResults.flatMap((r) => r?.web ?? []);

  const answered = (s: SourceStats) => s.calls > s.failed;
  const desearchX = stat("desearch", "x", "GET /twitter", Boolean(desearch));
  const duStats = [stat("data_universe", "x", "POST OnDemandData (X)", Boolean(dataUniverse)), stat("data_universe", "reddit", "POST OnDemandData (Reddit)", Boolean(dataUniverse))];
  if ((!desearch || (desearchX.calls + desearchX.notSent > 0 && !answered(desearchX))) && duStats.some(answered)) {
    note("Desearch (SN22) did not answer, so the trace used Data Universe (SN13) alone.");
  }
  if (dataUniverse && duStats.every((s) => s.calls + s.notSent > 0 && !answered(s)) && answered(desearchX)) {
    note("Data Universe (SN13) did not answer, so the trace used Desearch (SN22) alone and Reddit was not searched.");
  }

  // Merge in task order. A post found by more than one call keeps the first as its source and lists the others.
  const byKey = new Map<string, { post: SocialPost; related: string[] }>();
  const candidateList: { post: SocialPost; related: string[] }[] = [];
  for (const p of allPosts) {
    const key = `${p.platform}:${p.id}`;
    const existing = byKey.get(key) ?? byKey.get(p.url);
    if (existing) {
      if (p.call_id !== existing.post.call_id && !existing.related.includes(p.call_id)) existing.related.push(p.call_id);
      continue;
    }
    const entry = { post: p, related: [] as string[] };
    byKey.set(key, entry);
    byKey.set(p.url, entry);
    if (ingest.viralKeys.has(key) || ingest.viralKeys.has(p.url)) continue;
    candidateList.push(entry);
  }
  const relatedOf = new Map(candidateList.map((c) => [c.post, c.related]));
  const candidates = candidateList.map((c) => c.post);
  const refMs = reference.getTime();
  const earlier = candidates
    .filter((p): p is SocialPost & { posted_at: string } => p.posted_at !== null && Date.parse(p.posted_at) < refMs)
    .sort((a, b) => compareByTime(a, b));
  const comparable = earlier.filter((p) => (image ? p.media.length > 0 : p.text.trim().length > 0));
  const toCompare = comparable.slice(0, limits.maxVerify);

  type Unchecked = { kind: UncheckedKind; detail: string };
  const copies: Copy[] = [];
  const unchecked: Unchecked[] = [];
  let compared = 0;
  const matchNotCompared = (detail: string): MatchEvidence => ({
    method: "not_compared",
    phash_distance: null,
    dhash_distance: null,
    inliers: null,
    inlier_ratio: null,
    verified: false,
    reason: detail,
  });
  await runStep("verify", async (signal) => {
    await mapPool(toCompare, limits.verifyConcurrency, async (p) => {
      const copyId = `${p.platform}_${p.id}`.replace(/[^A-Za-z0-9_-]/g, "_");
      const media = image ? (p.media.find((m) => m.type === "photo") ?? p.media[0]!) : null;
      let match: MatchEvidence;
      let skip: Unchecked | null = null;
      rowStarted(`copy.${copyId}`, `Comparing ${p.url}`);
      if (signal.aborted) {
        skip = uncheckedFrom(signal.reason, signal, limits.verifyTimeoutMs);
        match = matchNotCompared(skip.detail);
      } else if (image && media) {
        const perCandidate = AbortSignal.any([signal, AbortSignal.timeout(limits.verifyTimeoutMs)]);
        try {
          const answer = MatcherEvidence.safeParse(await abortable(opts.verifyMatch(image, { url: media.url }, perCandidate), perCandidate));
          if (answer.success) match = answer.data;
          else {
            skip = { kind: "matcher_error", detail: "Not compared: the matcher answered in a shape core does not accept" };
            match = matchNotCompared(skip.detail);
          }
        } catch (err) {
          skip = uncheckedFrom(err, signal, limits.verifyTimeoutMs);
          match = matchNotCompared(skip.detail);
        }
      } else {
        const verified = caption ? quoteAppearsIn(caption, p.text) : false;
        match = {
          method: "text_exact",
          phash_distance: null,
          dhash_distance: null,
          inliers: null,
          inlier_ratio: null,
          verified,
          reason: verified ? "the viral text appears verbatim in this post" : "the viral text does not appear verbatim",
        };
      }
      if (skip) unchecked.push(skip);
      else compared += 1;
      const copy: Copy = {
        platform: p.platform,
        subnet: p.subnet,
        netuid: NETUID[p.subnet],
        call_id: p.call_id,
        raw_response_url: p.raw_response_url,
        related_call_ids: relatedOf.get(p) ?? [],
        state: skip ? "not_checked" : "result",
        reason: skip?.detail ?? null,
        copy_id: copyId,
        url: p.url,
        author: p.author,
        posted_at: p.posted_at,
        caption: p.text,
        media_url: media?.url ?? null,
        match,
      };
      copies.push(copy);
      rowResult(`copy.${copyId}`, copy.state, copy.reason, [p.call_id, ...copy.related_call_ids], copy);
    });
  });
  const overLimit = comparable.length - toCompare.length;
  copies.sort(compareByTime);

  const searchedSomething = [...stats.values()].some((s) => s.calls > s.failed);
  const earliest = selectEarliestVerified(
    copies.filter((c) => c.state === "result"),
    reference,
  );
  const failedWindows = windows.filter((_, i) => !windowCounts[i]!.xOk && !windowCounts[i]!.redditOk);
  const notCompared = unchecked.length + overLimit;
  if (earliest) {
    const uncheckedBefore = copies.filter((c) => c.state === "not_checked" && compareByTime(c, earliest) < 0).length;
    // Candidates over the limit are all later than the compared ones, so they cannot predate the headwater.
    const caveats = [
      uncheckedBefore > 0 ? `${plural(uncheckedBefore, "earlier candidate")} could not be compared` : null,
      failedWindows.length > 0 ? `${windowList(failedWindows)} could not be searched` : null,
    ].filter((c) => c !== null);
    if (caveats.length > 0) {
      note(`This is the earliest confirmed copy found, but ${caveats.join(" and ")}, so an earlier copy may exist.`);
    }
  }
  let headwater: Headwater;
  if (earliest) {
    headwater = {
      platform: earliest.platform,
      subnet: earliest.subnet,
      netuid: earliest.netuid,
      call_id: earliest.call_id,
      raw_response_url: earliest.raw_response_url,
      related_call_ids: [],
      state: "result",
      reason: null,
      copy_id: earliest.copy_id,
      url: earliest.url,
      author: earliest.author,
      posted_at: earliest.posted_at,
      caption: earliest.caption,
      gap_ms: refMs - Date.parse(earliest.posted_at),
    };
  } else {
    const empty = {
      platform: null,
      subnet: "local" as const,
      netuid: null,
      call_id: null,
      raw_response_url: null,
      related_call_ids: [],
      copy_id: null,
      url: null,
      author: null,
      posted_at: null,
      caption: null,
      gap_ms: null,
    };
    const problems: string[] = [];
    if (opts.signal?.aborted) problems.push("The trace was cancelled before it finished");
    else if (queryTerms.length === 0) problems.push("Nothing could be searched: there were no queries");
    else if (!searchedSomething) problems.push("No search source answered, so nothing was searched");
    else if (failedWindows.length > 0) problems.push(`${capitalize(windowList(failedWindows))} failed on every source`);
    if (notCompared > 0) {
      problems.push(`${plural(notCompared, "earlier candidate")} ${notCompared === 1 ? "was" : "were"} not compared: ${uncheckedSummary(unchecked, compared, toCompare.length, overLimit, limits)}`);
    }
    if (problems.length > 0) {
      headwater = { ...empty, state: "not_checked", reason: problems.join(". ") };
    } else {
      const searchedWindow = `${windows[windows.length - 1]!.start.slice(0, 10)} to ${windows[0]!.end.slice(0, 10)}`;
      const gaps = platformGaps(windows, windowCounts, Boolean(desearch) || Boolean(dataUniverse), Boolean(dataUniverse));
      headwater = {
        ...empty,
        state: "none_found",
        reason: `No earlier copy found in the searched window (${searchedWindow})${gaps ? `. ${gaps}` : ""}`,
      };
    }
  }
  rowResult("headwater", headwater.state, headwater.reason, headwater.call_id ? [headwater.call_id] : [], headwater);

  rowStarted("drift", "What changed in the caption");
  rowStarted("text_check", "Does the text read as machine-written");
  const driftStep = runStep("drift", async (signal): Promise<Drift> => {
    const base = {
      platform: null,
      subnet: "chutes" as const,
      netuid: NETUID.chutes,
      related_call_ids: [],
      model: chutes?.models.drift ?? null,
      label: null,
      quotes: [],
      call_id: null,
      raw_response_url: null,
    };
    if (!earliest) return { ...base, state: "not_applicable", reason: "No earlier copy was found, so there is no first caption to compare" };
    const hwCaption = earliest.caption.trim();
    const viralCaption = caption?.trim() ?? "";
    if (!hwCaption || !viralCaption) return { ...base, state: "not_applicable", reason: "One of the two posts has no caption" };
    if (!chutes) return { ...base, state: "not_checked", reason: "Chutes (SN64) is not configured" };
    if (chutesFailed) return { ...base, state: "not_checked", reason: "Skipped because Chutes (SN64) failed earlier in this receipt" };
    try {
      const result = await chutes.drift(ctxFor(signal), { headwater: hwCaption, viral: viralCaption });
      const quotes = result.data.quotes.map((q) => ({
        side: q.side,
        text: q.text,
        verified: quoteAppearsIn(q.text, q.side === "headwater" ? hwCaption : viralCaption),
      }));
      const rejected = quotes.filter((q) => !q.verified).length;
      if (rejected > 0) note(`${rejected} quote(s) from the drift model did not appear verbatim and are not shown.`);
      const row = { ...base, call_id: result.call.call_id, raw_response_url: result.call.raw_response_url, quotes };
      if (quotes.every((q) => !q.verified)) {
        return { ...row, state: "not_checked", reason: "None of the model's quotes appear verbatim in the captions, so its label is not shown" };
      }
      return { ...row, label: result.data.label, state: "result", reason: null };
    } catch (err) {
      const call = err instanceof AdapterCallError ? err.call : null;
      return { ...base, call_id: call?.call_id ?? null, raw_response_url: call?.raw_response_url ?? null, state: "not_checked", reason: reasonFor(err) };
    }
  });

  const textStep = runStep("text_check", async (signal): Promise<TextCheck> => {
    const base = { platform: null, subnet: "its_ai" as const, netuid: NETUID.its_ai, related_call_ids: [] as string[] };
    if (!itsAi) {
      return { ...base, call_id: null, raw_response_url: null, state: "not_applicable", reason: opts.itsAiOffReason ?? ITS_AI_OFF_REASON, items: [] };
    }
    const targets: { target: "viral" | "headwater"; text: string }[] = [];
    if (caption?.trim()) targets.push({ target: "viral", text: caption.trim() });
    if (earliest?.caption.trim()) targets.push({ target: "headwater", text: earliest.caption.trim() });
    const ctx = ctxFor(signal);
    const items = await mapPool(targets, 2, async ({ target, text }) => {
      if (text.length < ITS_AI_MIN_CHARS) {
        return { target, chars: text.length, score: null, call_id: null, raw_response_url: null, reason: `Too short to judge (${text.length} characters; It's AI needs ${ITS_AI_MIN_CHARS})` };
      }
      try {
        const res = await itsAi.scoreText(ctx, text, target);
        return { target, chars: text.length, score: res.data.score, call_id: res.call.call_id, raw_response_url: res.call.raw_response_url, reason: null };
      } catch (err) {
        const call = err instanceof AdapterCallError ? err.call : null;
        return { target, chars: text.length, score: null, call_id: call?.call_id ?? null, raw_response_url: call?.raw_response_url ?? null, reason: reasonFor(err) };
      }
    });
    const scored = items.find((i) => i.score !== null);
    if (scored) {
      return {
        ...base,
        call_id: scored.call_id,
        raw_response_url: scored.raw_response_url,
        related_call_ids: items.map((i) => i.call_id).filter((id): id is string => id !== null && id !== scored.call_id),
        state: "result",
        reason: null,
        items,
      };
    }
    const anyCall = items.find((i) => i.call_id);
    return {
      ...base,
      call_id: anyCall?.call_id ?? null,
      raw_response_url: anyCall?.raw_response_url ?? null,
      state: anyCall ? "not_checked" : "not_applicable",
      reason: items.map((i) => `${i.target}: ${i.reason}`).join("; ") || "There is no caption to score",
      items,
    };
  });

  const [drift, textCheck] = await Promise.all([driftStep, textStep]);
  rowResult("drift", drift.state, drift.reason, drift.call_id ? [drift.call_id] : [], drift);
  rowResult("text_check", textCheck.state, textCheck.reason, textCheck.call_id ? [textCheck.call_id] : [], textCheck);

  const mentionCurve = windows
    .map((w, i) => {
      const wc = windowCounts[i]!;
      return { start: w.start, end: w.end, x: wc.xOk ? wc.x.size : null, reddit: wc.redditOk ? wc.reddit.size : null };
    })
    .reverse();
  if (spreadWindow) mentionCurve.push({ start: spreadWindow.start, end: spreadWindow.end, x: amplifierResult.spreadCount, reddit: null });
  const amplifiers: Amplifiers = {
    platform: "x",
    subnet: "desearch",
    netuid: NETUID.desearch,
    call_id: amplifierResult.call_id,
    raw_response_url: amplifierResult.raw_response_url,
    related_call_ids: amplifierResult.related_call_ids,
    state: amplifierResult.state,
    reason: amplifierResult.reason,
    window: spreadWindow,
    images_verified: false,
    accounts: amplifierResult.accounts,
    mention_curve: mentionCurve,
  };
  rowResult("amplifiers", amplifiers.state, amplifiers.reason, amplifiers.call_id ? [amplifiers.call_id] : [], amplifiers);

  const sources: Searched["sources"] = [...stats.values()].map((s) => ({
    subnet: s.subnet,
    netuid: NETUID[s.subnet],
    platform: s.platform,
    endpoint: s.endpoint,
    calls: s.calls,
    failed_calls: s.failed,
    not_sent: s.notSent,
    ...sourceOutcome(s),
  }));

  const webLeads: Receipt["web_leads"] = [];
  const seenLinks = new Set<string>();
  for (const r of webResults) {
    if (seenLinks.has(r.link) || webLeads.length >= 10) continue;
    seenLinks.add(r.link);
    webLeads.push(r);
  }

  if (opts.signal?.aborted) note("The trace was cancelled before it finished; work that did not run is marked not checked.");
  const subnetCalls = calls.filter((c) => c.mode !== "local");
  const modes = new Set(subnetCalls.map((c) => c.mode));
  const liveCalls = subnetCalls.filter((c) => c.mode === "live");
  const sumCost = (list: CallRecord[]) => Math.round(list.reduce((sum, c) => sum + (c.cost_usd ?? 0), 0) * 1e6) / 1e6;
  const fixtureKinds = [...new Set(subnetCalls.map((c) => c.fixture_kind).filter((k) => k !== null))].sort();
  let mode: Receipt["mode"] = "local";
  if (modes.size > 1) mode = "mixed";
  else if (modes.has("live")) mode = "live";
  else if (modes.has("fixture")) mode = "fixture";

  const receipt = Receipt.parse({
    schema_version: RECEIPT_SCHEMA_VERSION,
    receipt_id: receiptId,
    created_at: createdAt.toISOString(),
    mode,
    fixture: modes.has("fixture"),
    fixture_kinds: fixtureKinds,
    reference_time: reference.toISOString(),
    input: receiptInput,
    viral_post: viral,
    describe,
    copies,
    headwater,
    drift,
    text_check: textCheck,
    amplifiers,
    web_leads: webLeads,
    searched: {
      sources,
      windows: windows.map((w) => ({ label: w.label, start: w.start, end: w.end })),
      queries: queryStrings,
      not_covered: [...NOT_COVERED],
      candidates: {
        found: candidates.length,
        earlier_than_viral: earlier.length,
        comparable: comparable.length,
        compared,
        not_compared: notCompared,
        verified: copies.filter((c) => c.state === "result" && c.match.verified).length,
      },
    },
    notes,
    calls,
    timings: { total_ms: Math.round(performance.now() - t0), steps },
    cost: {
      reported_usd: sumCost(liveCalls.filter((c) => c.cost_source === "x_desearch_cost_usd_header" || c.cost_source === "body_cost_usd")),
      estimated_usd: sumCost(liveCalls.filter((c) => c.cost_source === "estimate_from_list_price")),
      fixture_usd: sumCost(subnetCalls.filter((c) => c.cost_source === "fixture")),
      unpriced_calls: liveCalls.filter((c) => c.outcome === "ok" && c.cost_usd === null).length,
    },
  });
  emit({ type: "done", receipt, at: at() });
  return receipt;
}

