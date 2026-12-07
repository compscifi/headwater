import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_FIXTURE_DIR, type AdapterMode, type AdapterOptions } from "./adapter.ts";
import { ChutesAdapter, type ChutesModels } from "./adapters/chutes.ts";
import { DataUniverseAdapter } from "./adapters/dataUniverse.ts";
import { DesearchAdapter } from "./adapters/desearch.ts";
import { ItsAiAdapter } from "./adapters/itsAi.ts";
import type { ImageRef } from "./posts.ts";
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
export function fixtureVerifyMatch(scenario: string, fixtureDir = DEFAULT_FIXTURE_DIR): VerifyMatch {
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

/** The part of the matcher package (`matcher/src/index.ts`) core needs, typed structurally so core does not import it. */
export interface MatcherModule {
  verifyMatch(viral: Uint8Array | string, candidate: Uint8Array | string, opts?: { timeoutMs?: number; maxBytes?: number }): Promise<MatcherAnswer>;
}

/**
 * Wraps the matcher package as a VerifyMatch: bytes are passed when we have them, else the URL.
 * The matcher throws `ImageInputError` when it cannot load an image; core records that candidate as not compared.
 */
export function matcherVerifyMatch(matcher: MatcherModule, opts: { timeoutMs?: number; maxBytes?: number } = {}): VerifyMatch {
  const input = (ref: ImageRef): Uint8Array | string => {
    const value = ref.bytes ?? ref.url;
    if (value === undefined) throw Object.assign(new Error("no image bytes or URL"), { name: "ImageInputError" });
    return value;
  };
  return async (viral, candidate) => matcher.verifyMatch(input(viral), input(candidate), opts);
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[.*\])$/i;

/**
 * Downloads an image for Chutes and the matcher, capped at 8 MB, and hashes it.
 * Refuses non-HTTP(S) URLs and literal private or loopback hosts. It does not resolve DNS,
 * so a public deployment still needs an egress rule against private ranges.
 */
export async function httpFetchImage(url: string, signal: AbortSignal): Promise<ImageRef> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`refusing to fetch ${parsed.protocol} URL`);
  if (PRIVATE_HOST.test(parsed.hostname)) throw new Error(`refusing to fetch a private address (${parsed.hostname})`);
  const res = await fetch(url, {
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), headers: { "user-agent": "headwater-core/0.1" } });
  if (!res.ok) throw new Error(`image download failed: HTTP ${res.status}`);
  const mime = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  if (!mime.startsWith("image/")) throw new Error(`not an image (content-type ${mime || "missing"})`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) throw new Error(`image is larger than ${MAX_IMAGE_BYTES} bytes`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`image is larger than ${MAX_IMAGE_BYTES} bytes`);
  return { url, bytes, mime, sha256: createHash("sha256").update(bytes).digest("hex") };
}
