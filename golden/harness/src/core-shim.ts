/**
 * Wires the golden harness to the real pipeline: core's `traceReceipt` with live
 * adapters, the local image matcher, a file raw store and the core image fetcher.
 * There is no fallback. Missing keys or a missing matcher stop the run before any case.
 * The harness timeout reaches core as `signal`, so a timed-out case stops its paid calls.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAdapters,
  DEFAULT_LIMITS,
  FsRawStore,
  httpFetchImage,
  matcherVerifyMatch,
  traceReceipt,
  type MatcherModule,
  type TraceInput as CoreTraceInput,
  type TraceOptions,
  type VerifyMatch,
} from "@headwater/core";
import { HARNESS_DIR } from "./load.js";
import type { TraceFn } from "./receipt.js";
import type { TraceInput } from "./schema.js";

export const MATCHER_ENTRY = resolve(HARNESS_DIR, "../../matcher/src/index.ts");

const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);
const REDDIT_HOSTS = new Set(["reddit.com", "www.reddit.com", "old.reddit.com"]);

/**
 * Golden input to core input. Only the link, image URL or text goes through, plus a negative proxy's
 * upload time: no caption, search hint or expected date from the golden data, which would leak the answer.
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
      return { kind: "image_url", url: input.url, ...(input.posted_at === undefined ? {} : { posted_at: input.posted_at }) };
    case "text":
      return { kind: "text", text: input.text };
  }
}

/**
 * Loads the real matcher package and wraps it with core's `matcherVerifyMatch`, which hands it image bytes
 * only: core downloads every image through its guarded `httpFetchImage`, so the matcher never fetches a URL
 * from a subnet response. Core validates every answer, maps a rejection to `method: "none"` and records an
 * image it could not download, a throw or a per-candidate timeout as a `not_compared` copy. The matcher gets
 * the same 12 s limit as core's per-candidate deadline. Never substitutes `unavailableVerifyMatch` or
 * `fixtureVerifyMatch`.
 */
export async function loadMatcher(entry = MATCHER_ENTRY): Promise<VerifyMatch> {
  if (!existsSync(entry)) {
    throw new Error(
      `image matcher not found at ${entry}. Merge lead/matcher and run \`npm ci\` in matcher/. A golden run never uses a stand-in matcher.`,
    );
  }
  const mod = (await import(pathToFileURL(entry).href)) as { verifyMatch?: unknown };
  if (typeof mod.verifyMatch !== "function") throw new Error(`${entry} does not export verifyMatch`);
  return matcherVerifyMatch(mod as MatcherModule, { timeoutMs: DEFAULT_LIMITS.verifyTimeoutMs });
}

export interface GoldenTraceSetup {
  /** Raw responses go to `<rawDir>/<receipt_id>/<call_id>.json`. */
  rawDir: string;
  env?: Record<string, string | undefined>;
  matcherEntry?: string;
}

/** The harness's trace call: golden input mapped to core's, and the case timeout passed on as `signal`. */
export function goldenTraceFn(deps: Pick<TraceOptions, "adapters" | "verifyMatch" | "rawStore" | "fetchImage">): TraceFn {
  return (input, { signal }) => traceReceipt(toCoreInput(input), { ...deps, signal });
}

/** Builds the trace function for a counted run. Throws, naming what is missing, before any call. */
export async function createGoldenTrace(setup: GoldenTraceSetup): Promise<TraceFn> {
  const adapters = createAdapters({ mode: "live", ...(setup.env ? { env: setup.env } : {}) });
  const verifyMatch = await loadMatcher(setup.matcherEntry);
  return goldenTraceFn({ adapters, verifyMatch, rawStore: new FsRawStore({ dir: setup.rawDir }), fetchImage: httpFetchImage });
}
