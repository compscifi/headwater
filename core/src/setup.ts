import { readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_FIXTURE_DIR, type AdapterMode, type AdapterOptions } from "./adapter.ts";
import { ChutesAdapter, type ChutesModels } from "./adapters/chutes.ts";
import { DataUniverseAdapter } from "./adapters/dataUniverse.ts";
import { DesearchAdapter } from "./adapters/desearch.ts";
import { ItsAiAdapter } from "./adapters/itsAi.ts";
import { MatchEvidence } from "./schema.ts";
import type { TraceAdapters, VerifyMatch } from "./trace.ts";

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

/** Used when no matcher is connected: nothing can be verified, and every copy says why. */
export const unavailableVerifyMatch: VerifyMatch = async () => ({
  method: "unavailable",
  phash_distance: null,
  inliers: null,
  inlier_ratio: null,
  verified: false,
  detail: "image matcher not connected",
});

/**
 * Fixture-mode matcher: replays evidence from fixtures/matcher/<scenario>.json, keyed by candidate
 * media URL. It stands in for the real matcher in tests and the fixture CLI only.
 */
export function fixtureVerifyMatch(scenario: string, fixtureDir = DEFAULT_FIXTURE_DIR): VerifyMatch {
  let table: Promise<Record<string, unknown>> | null = null;
  return async (_viral, candidate) => {
    table ??= readFile(path.join(fixtureDir, "matcher", `${scenario}.json`), "utf8")
      .then((text) => (JSON.parse(text) as { matches: Record<string, unknown> }).matches)
      .catch(() => ({}));
    const hit = candidate.url ? (await table)[candidate.url] : undefined;
    if (!hit) return { ...(await unavailableVerifyMatch(_viral, candidate)), detail: "no fixture evidence for this candidate" };
    return MatchEvidence.parse(hit);
  };
}
