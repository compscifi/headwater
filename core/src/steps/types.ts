import type { ChutesAdapter } from "../adapters/chutes.ts";
import type { DataUniverseAdapter } from "../adapters/dataUniverse.ts";
import type { DesearchAdapter } from "../adapters/desearch.ts";
import type { ItsAiAdapter } from "../adapters/itsAi.ts";
import type { BudgetCaps } from "../budget.ts";
import type { TraceEventHandler } from "../events.ts";
import type { ImageRef } from "../posts.ts";
import type { RawStore } from "../rawStore.ts";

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

/** See "Timing budget" in core/README.md for how these add up against the 45 s p95 target. */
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
  /** Desearch X queries per window (each is one billed page): the lead query, then its broad forms. See `queries.ts`. */
  xQueriesPerWindow: number;
  webQueries: number;
  /** Dated web-index searches (`POST /search`), lead query first. */
  webIndexQueries: number;
  /** Data Universe `limit` per call. */
  duLimit: number;
  /** Most candidates compared, shared out across the windows. See `selectCandidates`. */
  maxVerify: number;
  verifyConcurrency: number;
  /** Most photos compared from one candidate post. X allows four, and the matching one is often not the first. */
  photosPerCandidate: number;
  /** Limit on one photo: its download plus one verifyMatch call. */
  verifyTimeoutMs: number;
  /** Desearch searches in flight at once (its free tier allows 20 X searches a minute). */
  desearchConcurrency: number;
  /** Data Universe calls in flight at once. Each takes 10 to 40 s, so all of them run together. */
  dataUniverseConcurrency: number;
  amplifierAccounts: number;
}

export const DEFAULT_LIMITS: TraceLimits = {
  xQueriesPerWindow: 3,
  webQueries: 2,
  webIndexQueries: 1,
  duLimit: 50,
  maxVerify: 40,
  verifyConcurrency: 4,
  photosPerCandidate: 4,
  verifyTimeoutMs: 12_000,
  desearchConcurrency: 6,
  dataUniverseConcurrency: 4,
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
  /**
   * Fetches image bytes for a URL: the viral image and every candidate. Defaults to the guarded
   * `httpFetchImage` when any adapter is live. With none (fixture runs, or `null`), images stay URL-only:
   * Chutes gets the URL and a bytes-only matcher records each candidate as not compared.
   */
  fetchImage?: ((url: string, signal: AbortSignal) => Promise<ImageRef>) | null;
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
