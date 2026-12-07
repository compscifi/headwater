/**
 * Rebuilds the three re-upload variants of eiffel-scan.jpg used by the demo-eiffel sample, so each
 * candidate copy has its own bytes and the matcher returns its own numbers. Deterministic: same input,
 * same parameters, same output.
 *
 *   node core/scripts/derive-demo-images.mjs
 *
 * Needs sharp from ../matcher (run `npm ci` there first).
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sharp = createRequire(path.join(here, "../../matcher/package.json"))("sharp");
const dir = path.join(here, "../fixtures/demo-images");
const source = path.join(dir, "eiffel-scan.jpg");

/** One mozjpeg-free baseline JPEG so the bytes do not depend on a libvips build flag. */
const jpeg = (quality) => ({ quality, mozjpeg: false, progressive: false, chromaSubsampling: "4:2:0" });

const { width, height } = await sharp(source).metadata();

// a: cropped to the central 86% of the frame, then recompressed hard (a tight crop re-posted on X).
const cropW = Math.round(width * 0.86);
const cropH = Math.round(height * 0.86);
await sharp(source)
  .extract({ left: Math.round((width - cropW) / 2), top: Math.round((height - cropH) / 2), width: cropW, height: cropH })
  .jpeg(jpeg(55))
  .toFile(path.join(dir, "eiffel-scan-a.jpg"));

// b: resized to 62% of the width with a slight blur (a thumbnail re-upload).
await sharp(source).resize({ width: Math.round(width * 0.62) }).blur(0.6).jpeg(jpeg(72)).toFile(path.join(dir, "eiffel-scan-b.jpg"));

// c: the full frame inside a grey screenshot border, scaled down (a screenshot of a post).
const inner = await sharp(source).resize({ width: Math.round(width * 0.8) }).jpeg(jpeg(80)).toBuffer();
await sharp(inner).extend({ top: 34, bottom: 34, left: 28, right: 28, background: { r: 232, g: 232, b: 228 } }).jpeg(jpeg(68)).toFile(path.join(dir, "eiffel-scan-c.jpg"));
