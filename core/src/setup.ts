import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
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

const PRIVATE_V4: [number, number][] = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10/8
  [0x64400000, 10], // 100.64/10 carrier-grade NAT
  [0x7f000000, 8], // 127/8 loopback
  [0xa9fe0000, 16], // 169.254/16 link-local (cloud metadata)
  [0xac100000, 12], // 172.16/12
  [0xc0000000, 24], // 192.0.0/24 protocol assignments
  [0xc0a80000, 16], // 192.168/16
  [0xc6120000, 15], // 198.18/15 benchmarking
  [0xe0000000, 4], // 224/4 multicast
  [0xf0000000, 4], // 240/4 reserved, broadcast
];

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);
}

/**
 * True for any address an image download must not reach. IPv4 is checked against the private and
 * reserved ranges; IPv6 is allowed only in global unicast 2000::/3, minus 6to4, Teredo and documentation
 * (so loopback, link-local, unique-local, IPv4-mapped and NAT64 forms are all refused).
 */
export function isPrivateAddress(ip: string): boolean {
  const host = ip.replace(/^\[|\]$/g, "").toLowerCase();
  const kind = isIP(host);
  if (kind === 4) {
    const n = v4ToInt(host);
    return PRIVATE_V4.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));
  }
  if (kind === 6) {
    if (host.startsWith("::")) return true;
    const first = Number.parseInt(host.split(":")[0] ?? "0", 16);
    const second = Number.parseInt(host.split(":")[1] ?? "0", 16);
    if (first < 0x2000 || first > 0x3fff) return true;
    if (first === 0x2002) return true;
    if (first === 0x2001 && (second === 0 || second === 0x0db8)) return true;
    return false;
  }
  return true;
}

export interface FetchImageOptions {
  /** Resolves a host name to every address it answers with. Defaults to the system resolver. */
  lookup?: (host: string) => Promise<string[]>;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
}

const systemLookup = async (host: string): Promise<string[]> =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Downloads an image for Chutes and the matcher, capped at 8 MB, and hashes it.
 * Refuses non-HTTP(S) URLs, redirects, and hosts that are or resolve to private, loopback, link-local or
 * reserved addresses. The fetch resolves the name again, so a host that changes its answer between the
 * two lookups (DNS rebinding) is not fully stopped; a public deployment still wants an egress rule.
 */
export async function httpFetchImage(url: string, signal: AbortSignal, options: FetchImageOptions = {}): Promise<ImageRef> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`refusing to fetch ${parsed.protocol} URL`);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  const refuse = (why: string) => new Error(`refusing to fetch a private address (${host}${why})`);
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host)) throw refuse("");
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw refuse("");
  } else {
    let addresses: string[];
    try {
      addresses = await (options.lookup ?? systemLookup)(host);
    } catch {
      throw new Error(`could not resolve ${host}`);
    }
    const bad = addresses.find(isPrivateAddress);
    if (addresses.length === 0 || bad) throw refuse(bad ? ` resolves to ${bad}` : " has no address");
  }
  const res = await (options.fetchImpl ?? fetch)(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    headers: { "user-agent": "headwater-core/0.1" },
  });
  if (!res.ok) throw new Error(`image download failed: HTTP ${res.status}`);
  const mime = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  if (!mime.startsWith("image/")) throw new Error(`not an image (content-type ${mime || "missing"})`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`image is larger than ${maxBytes} bytes`);
  const bytes = await readCapped(res, maxBytes);
  return { url, bytes, mime, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Reads a body chunk by chunk and stops as soon as it passes the cap, whatever content-length said. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`image is larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
