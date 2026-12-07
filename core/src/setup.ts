import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { defaultFixtureDir, type AdapterMode, type AdapterOptions } from "./adapter.ts";
import { ChutesAdapter, type ChutesModels } from "./adapters/chutes.ts";
import { DataUniverseAdapter } from "./adapters/dataUniverse.ts";
import { DesearchAdapter } from "./adapters/desearch.ts";
import { ItsAiAdapter } from "./adapters/itsAi.ts";
import { ImageInputError, type ImageRef } from "./posts.ts";
import { MatcherEvidence } from "./schema.ts";
import type { MatcherAnswer, TraceAdapters, VerifyMatch } from "./trace.ts";

export const KEY_ENV = {
  desearch: "DESEARCH_API_KEY",
  dataUniverse: "MACROCOSMOS_API_KEY",
  chutes: "CHUTES_API_KEY",
  itsAi: "ITSAI_API_KEY",
} as const;

export interface AdapterSetup {
  mode: AdapterMode;
  env?: Record<string, string | undefined>;
  /** Fixture mode: which recorded scenario to replay. */
  scenario?: string;
  fixtureDir?: string;
  /** It's AI stays off unless this is true (or ITSAI_ENABLED=1 in env). */
  itsAiEnabled?: boolean;
  chutesModels?: ChutesModels;
  shared?: Partial<AdapterOptions>;
}

/**
 * Builds the four adapters. Live mode needs DESEARCH_API_KEY, MACROCOSMOS_API_KEY and CHUTES_API_KEY
 * (plus ITSAI_API_KEY when It's AI is enabled) and throws one error naming every missing variable.
 */
export function createAdapters(setup: AdapterSetup): TraceAdapters {
  const env = setup.env ?? process.env;
  const itsAiOn = setup.itsAiEnabled ?? env.ITSAI_ENABLED === "1";
  if (setup.mode === "live") {
    const needed = [KEY_ENV.desearch, KEY_ENV.dataUniverse, KEY_ENV.chutes, ...(itsAiOn ? [KEY_ENV.itsAi] : [])];
    const missing = needed.filter((name) => !env[name]);
    if (missing.length > 0) {
      throw new Error(`live mode needs these environment variables: ${missing.join(", ")} (see core/.env.example)`);
    }
  }
  const base = (keyEnv: string): AdapterOptions => ({
    ...setup.shared,
    mode: setup.mode,
    apiKey: setup.mode === "live" ? env[keyEnv] : undefined,
    scenario: setup.scenario,
    fixtureDir: setup.fixtureDir,
  });
  return {
    desearch: new DesearchAdapter(base(KEY_ENV.desearch)),
    dataUniverse: new DataUniverseAdapter(base(KEY_ENV.dataUniverse)),
    chutes: new ChutesAdapter({ ...base(KEY_ENV.chutes), models: setup.chutesModels }),
    itsAi: itsAiOn ? new ItsAiAdapter(base(KEY_ENV.itsAi)) : null,
  };
}

/** Thrown when no image matcher is connected; every candidate it touches is recorded as not compared. */
export class MatcherUnavailableError extends Error {
  override name = "MatcherUnavailableError";
}

/** Used when no matcher is connected: nothing can be verified, so no copy is confirmed and the headwater says why. */
export const unavailableVerifyMatch: VerifyMatch = async () => {
  throw new MatcherUnavailableError("image matcher not connected");
};

/**
 * Fixture-mode matcher: replays evidence from fixtures/matcher/<scenario>.json, keyed by candidate
 * media URL. It stands in for the real matcher in tests and the fixture CLI only.
 */
export function fixtureVerifyMatch(scenario: string, fixtureDir = defaultFixtureDir()): VerifyMatch {
  let table: Promise<Record<string, unknown>> | null = null;
  return async (_viral, candidate) => {
    table ??= readFile(path.join(fixtureDir, "matcher", `${scenario}.json`), "utf8")
      .then((text) => (JSON.parse(text) as { matches: Record<string, unknown> }).matches)
      .catch(() => ({}));
    const hit = candidate.url ? (await table)[candidate.url] : undefined;
    if (!hit) throw new MatcherUnavailableError("no fixture evidence for this candidate");
    return MatcherEvidence.parse(hit);
  };
}

/**
 * Fixture-mode image loader: maps the invented media URLs in the demo fixtures to real image files in
 * `fixtures/demo-images/` (index.json), so the real matcher compares real pixels with no network access.
 * An unknown URL is an `ImageInputError`: that candidate is recorded as not compared.
 */
export function fixtureFetchImage(fixtureDir = defaultFixtureDir()): (url: string, signal: AbortSignal) => Promise<ImageRef> {
  let index: Promise<{ images: Record<string, string>; derived: Record<string, string> }> | null = null;
  return async (url, signal) => {
    signal.throwIfAborted();
    index ??= readFile(path.join(fixtureDir, "demo-images", "index.json"), "utf8")
      .then((text) => {
        const parsed = JSON.parse(text) as { images: Record<string, string>; derived?: Record<string, string> };
        return { images: parsed.images, derived: parsed.derived ?? {} };
      })
      .catch(() => ({ images: {}, derived: {} }));
    const { images, derived } = await index;
    const file = images[url];
    if (!file || file !== path.basename(file)) throw new ImageInputError(`no fixture image for ${url}`);
    const bytes = new Uint8Array(await readFile(path.join(fixtureDir, "demo-images", file)));
    const note = derived[file];
    return { url, bytes, mime: "image/jpeg", sha256: createHash("sha256").update(bytes).digest("hex"), ...(note ? { note } : {}) };
  };
}

/** The part of the matcher package (`matcher/src/index.ts`) core needs, typed structurally so core does not import it. */
export interface MatcherModule {
  verifyMatch(viral: Uint8Array | string, candidate: Uint8Array | string, opts?: { timeoutMs?: number; maxBytes?: number }): Promise<MatcherAnswer>;
}

/**
 * Wraps the matcher package as a VerifyMatch. Core hands it image bytes only, downloaded through its own
 * guarded `httpFetchImage`, so the matcher never fetches a URL from a subnet response on core's behalf.
 * A URL-only ImageRef throws `ImageInputError`, and the matcher throws the same when it cannot decode an
 * image; core records that candidate as not compared.
 */
export function matcherVerifyMatch(matcher: MatcherModule, opts: { timeoutMs?: number; maxBytes?: number } = {}): VerifyMatch {
  const input = (ref: ImageRef, which: string): Uint8Array => {
    if (!ref.bytes) throw new ImageInputError(`core passes image bytes only, and the ${which} image was not downloaded`);
    return ref.bytes;
  };
  return async (viral, candidate) => matcher.verifyMatch(input(viral, "viral"), input(candidate, "candidate"), opts);
}
