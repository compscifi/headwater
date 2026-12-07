/**
 * Wires the golden harness to the real pipeline: core's `traceReceipt` with live
 * adapters, the local image matcher, a file raw store and the core image fetcher.
 * There is no fallback. Missing keys or a missing matcher stop the run before any case.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAdapters,
  FsRawStore,
  httpFetchImage,
  traceReceipt,
  type ImageRef,
  type MatchEvidence,
  type TraceInput as CoreTraceInput,
  type TraceOptions as CoreTraceOptions,
  type VerifyMatch,
} from "@headwater/core";
import { HARNESS_DIR } from "./load.js";
import type { TraceFn } from "./receipt.js";
import type { TraceInput } from "./schema.js";

export const MATCHER_ENTRY = resolve(HARNESS_DIR, "../../matcher/src/index.ts");

const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);
const REDDIT_HOSTS = new Set(["reddit.com", "www.reddit.com", "old.reddit.com"]);

/**
 * Golden input to core input. Only the link, image URL or text goes through: no date,
 * caption or search hint from the golden data, which would leak the answer.
 */
export function toCoreInput(input: TraceInput): CoreTraceInput {
  switch (input.kind) {
    case "post_url": {
      const host = new URL(input.url).hostname.toLowerCase();
      if (X_HOSTS.has(host)) return { kind: "x_url", url: input.url };
      if (REDDIT_HOSTS.has(host)) return { kind: "reddit_url", url: input.url };
      throw new Error(`no core input kind for a post on ${host}`);
    }
    case "image_url":
      return { kind: "image_url", url: input.url };
    case "text":
      return { kind: "text", text: input.text };
  }
}

/** The part of `@headwater/matcher` the shim uses (`matcher/src/verify.ts` on lead/matcher). */
export interface MatcherEvidence {
  method: string;
  phash_distance: number;
  dhash_distance: number;
  inliers: number;
  inlier_ratio: number;
  verified: boolean;
  reason: string;
}
export type MatcherVerify = (viral: Uint8Array | string, candidate: Uint8Array | string) => Promise<MatcherEvidence>;

/**
 * Matcher evidence in core's shape. The matcher always runs ORB + RANSAC before it decides,
 * so a rejection ("none") is reported as a keypoint_ransac comparison that did not verify.
 */
export function toCoreEvidence(e: MatcherEvidence): MatchEvidence {
  const method = { perceptual_hash: "phash", orb_ransac: "keypoint_ransac", none: "keypoint_ransac" }[e.method];
  if (!method) throw new Error(`matcher returned an unknown method "${e.method}"`);
  if (e.method === "none" && e.verified) throw new Error("matcher returned method none with verified=true");
  return {
    method: method as MatchEvidence["method"],
    phash_distance: e.phash_distance,
    inliers: e.inliers,
    inlier_ratio: e.inlier_ratio,
    verified: e.verified,
    detail: e.reason,
  };
}

function imageInput(ref: ImageRef): Uint8Array | string {
  const input = ref.bytes ?? ref.url;
  if (input === undefined) throw new Error("image reference has neither bytes nor a URL");
  return input;
}

export function adaptMatcher(verify: MatcherVerify): VerifyMatch {
  return async (viral, candidate) => toCoreEvidence(await verify(imageInput(viral), imageInput(candidate)));
}

/** Loads the real matcher. Never substitutes core's `unavailableVerifyMatch` or `fixtureVerifyMatch`. */
export async function loadMatcher(entry = MATCHER_ENTRY): Promise<VerifyMatch> {
  if (!existsSync(entry)) {
    throw new Error(
      `image matcher not found at ${entry}. Merge lead/matcher and run \`npm ci\` in matcher/. A golden run never uses a stand-in matcher.`,
    );
  }
  const mod = (await import(pathToFileURL(entry).href)) as { verifyMatch?: unknown };
  if (typeof mod.verifyMatch !== "function") throw new Error(`${entry} does not export verifyMatch`);
  return adaptMatcher(mod.verifyMatch as MatcherVerify);
}

export interface GoldenTraceSetup {
  /** Raw responses go to `<rawDir>/<receipt_id>/<call_id>.json`. */
  rawDir: string;
  env?: Record<string, string | undefined>;
  matcherEntry?: string;
}

/** Builds the trace function for a counted run. Throws, naming what is missing, before any call. */
export async function createGoldenTrace(setup: GoldenTraceSetup): Promise<TraceFn> {
  const adapters = createAdapters({ mode: "live", ...(setup.env ? { env: setup.env } : {}) });
  const verifyMatch = await loadMatcher(setup.matcherEntry);
  const rawStore = new FsRawStore({ dir: setup.rawDir });
  return (input, { signal }) => {
    // TODO(core): `TraceOptions.signal` is being added on lead/core so a timeout stops paid calls.
    // Until it lands core ignores this field, and run-case.ts still records the timeout.
    const options: CoreTraceOptions & { signal: AbortSignal } = {
      adapters,
      verifyMatch,
      rawStore,
      fetchImage: httpFetchImage,
      signal,
    };
    return traceReceipt(toCoreInput(input), options);
  };
}
