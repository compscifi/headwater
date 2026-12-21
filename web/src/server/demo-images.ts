import "server-only";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { fixtureDir } from "./paths";

/**
 * The photographs behind the sample receipts, served so the receipt can show them. Only files named in
 * `core/fixtures/demo-images/index.json` can be served, looked up by the receipt's own references: a copy's
 * `media_url`, or the sha256 of an uploaded sample image. Nothing in a request is ever used as a path.
 */
const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const SAFE_NAME = /^[a-z0-9][a-z0-9-]*\.(jpe?g|png|webp)$/;
const SHA256 = /^[0-9a-f]{64}$/;

export type DemoImage = { name: string; type: string; bytes: Uint8Array };

type Index = { dir: string; byMedia: Map<string, string>; files: string[]; bySha?: Map<string, string> };

const indexes = new Map<string, Promise<Index>>();

async function loadIndex(dir: string): Promise<Index> {
  const raw: unknown = JSON.parse(await readFile(path.join(/* turbopackIgnore: true */ dir, "index.json"), "utf8"));
  const images = typeof raw === "object" && raw !== null && "images" in raw ? (raw as { images: unknown }).images : null;
  const byMedia = new Map<string, string>();
  if (typeof images === "object" && images !== null) {
    for (const [media, name] of Object.entries(images)) {
      if (typeof name === "string" && SAFE_NAME.test(name)) byMedia.set(media, name);
    }
  }
  return { dir, byMedia, files: [...new Set(byMedia.values())] };
}

function index(dir: string): Promise<Index> {
  let found = indexes.get(dir);
  if (!found) {
    found = loadIndex(dir);
    found.catch(() => indexes.delete(dir));
    indexes.set(dir, found);
  }
  return found;
}

async function read(ix: Index, name: string): Promise<DemoImage | null> {
  const file = path.resolve(/* turbopackIgnore: true */ ix.dir, name);
  if (path.dirname(file) !== path.resolve(/* turbopackIgnore: true */ ix.dir)) return null;
  const type = TYPES[path.extname(name)];
  if (!type) return null;
  try {
    return { name, type, bytes: new Uint8Array(await readFile(/* turbopackIgnore: true */ file)) };
  } catch {
    return null;
  }
}

async function shaIndex(ix: Index): Promise<Map<string, string>> {
  if (!ix.bySha) {
    const bySha = new Map<string, string>();
    for (const name of ix.files) {
      const image = await read(ix, name);
      if (image) bySha.set(createHash("sha256").update(image.bytes).digest("hex"), name);
    }
    ix.bySha = bySha;
  }
  return ix.bySha;
}

export const demoImageDir = (): string => path.join(/* turbopackIgnore: true */ fixtureDir(), "demo-images");

/** Says whether two images are the same picture. Errors count as no match. */
export type SamePicture = (a: Uint8Array, b: Uint8Array, signal: AbortSignal) => Promise<boolean>;

/**
 * Which example image these bytes are: an identical file in the index first, else the first of `candidates` (file
 * names in the same folder, from code) that the matcher confirms, compared in parallel. Null when none is the same picture.
 */
export async function identifyDemoImage(
  bytes: Uint8Array,
  candidates: readonly string[],
  samePicture: SamePicture,
  options: { dir?: string; signal?: AbortSignal } = {},
): Promise<string | null> {
  const ix = await index(options.dir ?? demoImageDir());
  const identical = (await shaIndex(ix)).get(createHash("sha256").update(bytes).digest("hex"));
  if (identical) return identical;

  const images = await Promise.all(candidates.filter((name) => SAFE_NAME.test(name)).map((name) => read(ix, name)));
  // The first confirmed match wins and cancels the comparisons still running.
  const won = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, won.signal]) : won.signal;
  try {
    return await Promise.any(
      images.map(async (image) => {
        if (image && (await samePicture(bytes, image.bytes, signal).catch(() => false))) return image.name;
        throw new Error("not the same picture");
      }),
    );
  } catch {
    return null;
  } finally {
    won.abort();
  }
}

/** The allow-listed image a receipt reference points at, or null. */
export async function findDemoImage(ref: { media?: string | null; sha256?: string | null }, dir: string = demoImageDir()): Promise<DemoImage | null> {
  const ix = await index(dir);
  let name: string | undefined;
  if (ref.media) name = ix.byMedia.get(ref.media);
  else if (ref.sha256 && SHA256.test(ref.sha256)) name = (await shaIndex(ix)).get(ref.sha256);
  return name ? read(ix, name) : null;
}
