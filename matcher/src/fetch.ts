import { lookup as dnsLookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPublicAddress } from "./address.ts";
import { MATCH_CONFIG } from "./config.ts";
import { ImageInputError } from "./errors.ts";
import { TEST_HOOKS } from "./internal.ts";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export interface FetchOptions {
  maxBytes?: number;
  /** One timeout covering DNS, every hop and the whole body. */
  timeoutMs?: number;
  /** Tests only, keyed by a symbol the package does not export. */
  [TEST_HOOKS]?: FetchTestHooks;
}

export interface FetchTestHooks {
  /** Hostname resolver in place of the system one. */
  resolve?: Resolver;
  /** Exact addresses exempt from the public-address rule. */
  allowAddresses?: readonly string[];
}

const systemResolve: Resolver = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));

/**
 * GET an image with a byte cap and one timeout covering DNS, every hop and
 * the whole body. Each hop resolves its hostname once, refuses it if any
 * resolved address is not public unicast, and connects to the address it
 * checked, so a second DNS answer cannot swap in a private one. Redirects
 * are followed by hand and re-checked the same way. Every failure is an
 * ImageInputError.
 */
export async function fetchImage(start: URL, opts: FetchOptions = {}): Promise<Buffer> {
  const timeoutMs = opts.timeoutMs ?? MATCH_CONFIG.input.fetchTimeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  let url = start;
  try {
    for (let hop = 0; ; hop++) {
      const res = await requestPinned(url, opts, signal);
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
        res.destroy();
        const location = res.headers.location;
        if (!location) throw new ImageInputError(`redirect without location from ${url.host}`);
        if (hop >= MATCH_CONFIG.input.maxRedirects) throw new ImageInputError("too many redirects");
        url = new URL(location, url);
        continue;
      }
      return await readBody(res, url, opts.maxBytes ?? MATCH_CONFIG.input.maxBytes);
    }
  } catch (err) {
    if (err instanceof ImageInputError) throw err;
    if (signal.aborted) throw new ImageInputError(`timed out after ${timeoutMs} ms fetching ${url.host}`, { cause: err });
    const code = (err as { code?: string }).code;
    throw new ImageInputError(`could not fetch ${url.host}: ${code ?? (err as Error).message}`, { cause: err });
  }
}

/** Resolves within the fetch's timeout: a resolver that never answers does not hold the request open. */
function resolveWithin(resolve: Resolver, host: string, signal: AbortSignal): Promise<readonly ResolvedAddress[]> {
  signal.throwIfAborted();
  return new Promise((ok, fail) => {
    const onAbort = () => fail(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    resolve(host).then(
      (a) => {
        signal.removeEventListener("abort", onAbort);
        ok(a);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        fail(err);
      },
    );
  });
}

async function vetHost(url: URL, opts: FetchOptions, signal: AbortSignal): Promise<ResolvedAddress> {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ImageInputError(`unsupported protocol ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  let addresses: readonly ResolvedAddress[];
  const hooks = opts[TEST_HOOKS];
  if (literal) addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  else {
    try {
      addresses = await resolveWithin(hooks?.resolve ?? systemResolve, host, signal);
    } catch (err) {
      if (signal.aborted) throw err;
      throw new ImageInputError(`could not resolve ${host}`, { cause: err });
    }
  }
  if (addresses.length === 0) throw new ImageInputError(`could not resolve ${host}`);
  const allowed = new Set(hooks?.allowAddresses ?? []);
  const bad = addresses.find((a) => !allowed.has(a.address) && !isPublicAddress(a.address));
  if (bad) {
    const what = literal ? "it is the" : "it resolves to the";
    throw new ImageInputError(`refusing to fetch ${host}: ${what} private or reserved address ${bad.address}`);
  }
  return addresses[0]!;
}

async function requestPinned(url: URL, opts: FetchOptions, signal: AbortSignal): Promise<IncomingMessage> {
  const pinned = await vetHost(url, opts, signal);
  const lookup = ((_host, options, callback) => {
    if (options.all) callback(null, [pinned]);
    else callback(null, pinned.address, pinned.family);
  }) as LookupFunction;
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, {
      method: "GET",
      agent: false,
      lookup,
      signal,
      headers: { accept: "image/*", "accept-encoding": "identity", "user-agent": "headwater-matcher/0.1" },
    });
    req.once("response", resolve);
    req.once("error", reject);
    req.end();
  });
}

async function readBody(res: IncomingMessage, url: URL, maxBytes: number): Promise<Buffer> {
  try {
    if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
      throw new ImageInputError(`HTTP ${res.statusCode} from ${url.host}`);
    }
    const declared = Number(res.headers["content-length"]);
    if (declared > maxBytes) throw new ImageInputError(`image is ${declared} bytes, cap is ${maxBytes}`);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of res as AsyncIterable<Buffer>) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new ImageInputError(`image exceeds ${maxBytes} byte cap`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    res.destroy();
  }
}
