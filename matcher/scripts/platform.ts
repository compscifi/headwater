import { createRequire } from "node:module";
import sharp from "sharp";

/** Where an eval ran: results differ slightly across decoders and CPUs, so every table records it. */
export function platform(): string {
  const opencv = (createRequire(import.meta.url)("@techstark/opencv-js/package.json") as { version: string }).version;
  return `${process.platform} ${process.arch}, Node ${process.versions.node}, sharp ${sharp.versions.sharp}, libvips ${sharp.versions.vips}, OpenCV.js ${opencv}`;
}
