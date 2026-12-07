import sharp, { type OutputInfo } from "sharp";
import { MATCH_CONFIG } from "./config.ts";
import { ImageInputError } from "./errors.ts";
import { fetchImage, type FetchOptions } from "./fetch.ts";
import { dhashFromGray, phashFromGray } from "./hash.ts";

export type ImageInput = Buffer | Uint8Array | string | URL;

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

export async function loadBytes(input: ImageInput, opts: FetchOptions = {}): Promise<Buffer> {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(input);
  } catch (err) {
    throw new ImageInputError("not a valid URL", { cause: err });
  }
  return fetchImage(url, opts);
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
