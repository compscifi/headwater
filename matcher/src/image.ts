import { isIP } from "node:net";
import sharp, { type OutputInfo } from "sharp";
import { MATCH_CONFIG } from "./config.ts";
import { dhashFromGray, phashFromGray } from "./hash.ts";

export type ImageInput = Buffer | Uint8Array | string | URL;

export interface FetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  /** Allow loopback and private-network hosts. Tests only. */
  allowPrivateHosts?: boolean;
}

export interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface PreparedImage {
  /** Size after EXIF orientation, before any resizing. */
  width: number;
  height: number;
  phash: bigint;
  dhash: bigint;
  /** Grayscale copy, long side at most MATCH_CONFIG.orb.workingMaxSide. */
  working: GrayImage;
}

export class ImageInputError extends Error {
  override name = "ImageInputError";
}

export async function loadBytes(input: ImageInput, opts: FetchOptions = {}): Promise<Buffer> {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return fetchImage(input instanceof URL ? input : new URL(input), opts);
}

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^0\./];

function assertPublicHost(url: URL, allowPrivate: boolean): void {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ImageInputError(`unsupported protocol ${url.protocol}`);
  }
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const literal = isIP(host);
  const blocked =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    (literal === 4 && PRIVATE_V4.some((re) => re.test(host))) ||
    (literal === 6 && (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")));
  if (blocked) throw new ImageInputError(`refusing to fetch private host ${host}`);
}

/**
 * GET an image with a byte cap and one timeout covering redirects and the
 * whole body. Redirects are followed by hand so each hop is re-checked.
 */
async function fetchImage(start: URL, opts: FetchOptions): Promise<Buffer> {
  const maxBytes = opts.maxBytes ?? MATCH_CONFIG.input.maxBytes;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? MATCH_CONFIG.input.fetchTimeoutMs);
  let url = start;
  for (let hop = 0; ; hop++) {
    assertPublicHost(url, opts.allowPrivateHosts ?? false);
    const res = await fetch(url, { redirect: "manual", signal, headers: { accept: "image/*" } });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel();
      if (!location) throw new ImageInputError(`redirect without location from ${url.host}`);
      if (hop >= MATCH_CONFIG.input.maxRedirects) throw new ImageInputError("too many redirects");
      url = new URL(location, url);
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new ImageInputError(`HTTP ${res.status} from ${url.host}`);
    }
    const declared = Number(res.headers.get("content-length"));
    if (declared > maxBytes) {
      await res.body.cancel();
      throw new ImageInputError(`image is ${declared} bytes, cap is ${maxBytes}`);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new ImageInputError(`image exceeds ${maxBytes} byte cap`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
}

/**
 * Decode (JPEG, PNG, WebP, GIF first frame, ...), apply EXIF orientation,
 * flatten alpha onto white, then derive both hashes and the ORB working copy.
 */
export async function prepareImage(bytes: Buffer): Promise<PreparedImage> {
  const { input, hash, orb } = MATCH_CONFIG;
  let upright: { data: Buffer; info: OutputInfo };
  try {
    upright = await sharp(bytes, { limitInputPixels: input.maxInputPixels })
      .rotate()
      .flatten({ background: input.flattenBackground })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (err) {
    throw new ImageInputError(`cannot decode image: ${(err as Error).message}`);
  }
  const { width, height } = upright.info;
  if (upright.info.channels !== 1) throw new ImageInputError(`expected 1 channel, got ${upright.info.channels}`);
  // Raw single-channel input is written back as sRGB unless b-w is forced.
  const fromGray = () => sharp(upright.data, { raw: { width, height, channels: 1 } }).toColourspace("b-w");

  const [phashPixels, dhashPixels, working] = await Promise.all([
    fromGray().resize(hash.phashSize, hash.phashSize, { fit: "fill" }).raw().toBuffer(),
    fromGray().resize(hash.dhashWidth, hash.dhashHeight, { fit: "fill" }).raw().toBuffer(),
    fromGray()
      .resize(orb.workingMaxSide, orb.workingMaxSide, { fit: "inside", withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);
  if (working.info.channels !== 1) throw new ImageInputError(`expected 1 channel, got ${working.info.channels}`);

  return {
    width,
    height,
    phash: phashFromGray(phashPixels),
    dhash: dhashFromGray(dhashPixels),
    working: { data: working.data, width: working.info.width, height: working.info.height },
  };
}
