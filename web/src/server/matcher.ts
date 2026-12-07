import "server-only";

import { ImageInputError, type VerifyMatch } from "@headwater/core";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { packageDir } from "./paths";

/** The slice of `createMatcherPool()` the trace needs. */
export interface MatcherPool {
  verifyMatch(viral: Uint8Array, candidate: Uint8Array, opts?: { signal?: AbortSignal }): ReturnType<VerifyMatch>;
  close(): Promise<void>;
}

/** Workers are 190 MB each when warm, and the machine is shared: never more than this. */
export const MAX_POOL_SIZE = 3;

export function poolSize(env: Record<string, string | undefined> = process.env): number {
  const asked = Number.parseInt(env.HW_POOL ?? "", 10);
  return Math.min(MAX_POOL_SIZE, Number.isFinite(asked) && asked >= 1 ? asked : 2);
}

/**
 * Loads `matcher/` the way Node would, not through the bundler: its worker pool starts a `Worker` from its
 * own file, and a bundler would turn that file into a chunk that is not a worker script. Node 24 runs the
 * TypeScript source directly. `next.config.ts` ships the folder and its dependencies with the function.
 */
async function loadMatcherModule(): Promise<{ createMatcherPool(opts?: { size?: number; deadlineMs?: number }): MatcherPool }> {
  const entry = pathToFileURL(path.join(packageDir("matcher"), "src", "index.ts")).href;
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ entry);
}

const GLOBAL_KEY = Symbol.for("headwater.matcherPool");
type WithPool = typeof globalThis & { [GLOBAL_KEY]?: Promise<MatcherPool> };

/** One pool per server instance, created on the first comparison. */
export function sharedMatcherPool(): Promise<MatcherPool> {
  const g = globalThis as WithPool;
  g[GLOBAL_KEY] ??= loadMatcherModule()
    .then((m) => m.createMatcherPool({ size: poolSize() }))
    .catch((err: unknown) => {
      g[GLOBAL_KEY] = undefined;
      throw err;
    });
  return g[GLOBAL_KEY];
}

/**
 * Core's VerifyMatch over a matcher pool. Images arrive as bytes only, so the matcher never fetches a
 * URL taken from a subnet response; the pool runs each comparison on a worker under a deadline.
 */
export function poolVerifyMatch(getPool: () => Promise<MatcherPool> = sharedMatcherPool): VerifyMatch {
  return async (viral, candidate, signal) => {
    if (!viral.bytes || !candidate.bytes) {
      throw new ImageInputError("the matcher takes image bytes only, and one image was not downloaded");
    }
    const pool = await getPool();
    return pool.verifyMatch(viral.bytes, candidate.bytes, { signal });
  };
}
