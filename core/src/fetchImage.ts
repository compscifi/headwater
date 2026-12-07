import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPrivateAddress } from "./address.ts";
import type { ImageRef } from "./posts.ts";

export interface FetchImageOptions {
  /** Resolves a host name to every address it answers with. Defaults to the system resolver. */
  lookup?: (host: string) => Promise<string[]>;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /**
   * Exact addresses exempt from the private-address rule, to reach a loopback server in tests.
   * Refused outright when NODE_ENV is "production" (Vercel functions run with it), so a test allowlist cannot ship.
   */
  unsafeAllowAddressesForTests?: readonly string[];
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

const systemLookup = async (host: string): Promise<string[]> =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

interface Pinned {
  address: string;
  family: 4 | 6;
}

/**
 * Downloads an image for Chutes and the matcher, capped at 8 MB, and hashes it.
 *
 * Every hop resolves its host once, refuses it if the host is or resolves to anything but public unicast
 * (private, loopback, link-local, CGNAT, benchmarking, multicast, reserved, IPv4-mapped, NAT64, ULA),
 * and then connects to the exact address it checked, so a second DNS answer cannot swap in a private one
 * (DNS rebinding). Redirects are followed by hand, at most three, and each hop is checked the same way.
 * One timeout covers every hop and the whole body.
 */
export async function httpFetchImage(url: string, signal: AbortSignal, options: FetchImageOptions = {}): Promise<ImageRef> {
  if ((options.unsafeAllowAddressesForTests?.length ?? 0) > 0 && process.env.NODE_ENV === "production") {
    throw new Error("unsafeAllowAddressesForTests is not allowed when NODE_ENV is production");
  }
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const timer = AbortSignal.timeout(timeoutMs);
  const deadline = AbortSignal.any([signal, timer]);
  let current = new URL(url);
  try {
    for (let hop = 0; ; hop++) {
      const res = await requestPinned(current, await vetHost(current, options), deadline);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.destroy();
        const location = res.headers.location;
        if (!location) throw new Error(`redirect from ${current.host} has no location`);
        if (hop >= maxRedirects) throw new Error(`more than ${maxRedirects} redirects`);
        current = new URL(location, current);
        continue;
      }
      const { bytes, mime } = await readImage(res, maxBytes);
      return { url, bytes, mime, sha256: createHash("sha256").update(bytes).digest("hex") };
    }
  } catch (err) {
    if (signal.aborted) throw signal.reason;
    if (timer.aborted) throw new Error(`image download from ${current.host} timed out after ${timeoutMs / 1000} s`, { cause: err });
    throw err;
  }
}

/** Checks one hop's URL and returns the single address the request is allowed to connect to. */
async function vetHost(url: URL, options: FetchImageOptions): Promise<Pinned> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`refusing to fetch ${url.protocol} URL`);
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  const refuse = (why: string) => new Error(`refusing to fetch a private address (${host}${why})`);
  const allowed = new Set(options.unsafeAllowAddressesForTests ?? []);
  const blocked = (ip: string) => !allowed.has(ip) && isPrivateAddress(ip);
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host)) throw refuse("");
  const literal = isIP(host);
  if (literal) {
    if (blocked(host)) throw refuse("");
    return { address: host, family: literal === 6 ? 6 : 4 };
  }
  let addresses: string[];
  try {
    addresses = await (options.lookup ?? systemLookup)(host);
  } catch {
    throw new Error(`could not resolve ${host}`);
  }
  const bad = addresses.find(blocked);
  if (bad) throw refuse(` resolves to ${bad}`);
  const first = addresses[0];
  if (first === undefined) throw refuse(" has no address");
  return { address: first, family: isIP(first) === 6 ? 6 : 4 };
}

function requestPinned(url: URL, pinned: Pinned, signal: AbortSignal): Promise<IncomingMessage> {
  const lookup = ((_host, opts, callback) => {
    if (opts.all) callback(null, [pinned]);
    else callback(null, pinned.address, pinned.family);
  }) as LookupFunction;
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, {
      method: "GET",
      agent: false,
      lookup,
      signal,
      headers: { accept: "image/*", "accept-encoding": "identity", "user-agent": "headwater-core/0.1" },
    });
    req.once("response", resolve);
    req.once("error", reject);
    req.end();
  });
}

/** Reads a body chunk by chunk and stops as soon as it passes the cap, whatever content-length said. */
async function readImage(res: IncomingMessage, maxBytes: number): Promise<{ bytes: Uint8Array; mime: string }> {
  try {
    const status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) throw new Error(`image download failed: HTTP ${status}`);
    const mime = res.headers["content-type"]?.split(";")[0]?.trim() ?? "";
    if (!mime.startsWith("image/")) throw new Error(`not an image (content-type ${mime || "missing"})`);
    const declared = Number(res.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`image is larger than ${maxBytes} bytes`);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of res as AsyncIterable<Buffer>) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new Error(`image is larger than ${maxBytes} bytes`);
      chunks.push(chunk);
    }
    return { bytes: new Uint8Array(Buffer.concat(chunks)), mime };
  } finally {
    res.destroy();
  }
}
