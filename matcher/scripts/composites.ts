/**
 * Composites and stickers. A composite pastes a crop of one photo (the
 * element) onto another (the background); compared with the element's
 * source it must be rejected, since less than half of either image is the
 * other. A whole photo inset into another one is a copy, and so is a photo
 * with a sticker (a flat graphic with text) or meme lettering over it. A composite
 * against its background photo is an edited copy and is reported but not
 * counted. Written to test-images/generated/composites/ (git-ignored).
 * Run: npm run transforms
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { BASES, GENERATED_DIR, ORIGINALS_DIR } from "./corpus.ts";
import type { ReportedPair } from "./pairs.ts";

const FONT = "DejaVu Sans, Liberation Sans, Arial, Helvetica, sans-serif";
export const COMPOSITE_DIR = `${GENERATED_DIR}composites/`;

/** [element source, background]: unrelated photos. */
const COMPOSITES = [
  ["lighthouse", "flood-street"],
  ["market-a", "flood-aerial-a"],
  ["bike-protest-a", "lighthouse"],
  ["flood-aerial-a", "market-a"],
] as const;

interface CompositeStyle {
  name: string;
  /** Share of the source photo's area the element crop takes. */
  ofSource: number;
  /** Share of the composite's area the pasted element covers. */
  ofComposite: number;
  /** Element centre, as a fraction of the composite's width and height. */
  at: [number, number];
  /** White picture-in-picture border, in pixels. */
  border: number;
}

const STYLES: readonly CompositeStyle[] = [
  { name: "small-corner", ofSource: 0.12, ofComposite: 0.15, at: [0.27, 0.3], border: 0 },
  { name: "quarter-centre", ofSource: 0.25, ofComposite: 0.3, at: [0.5, 0.5], border: 0 },
  { name: "large-offset", ofSource: 0.4, ofComposite: 0.42, at: [0.6, 0.55], border: 0 },
  { name: "pip-quarter", ofSource: 0.25, ofComposite: 0.22, at: [0.7, 0.68], border: 8 },
  { name: "pip-large", ofSource: 0.4, ofComposite: 0.35, at: [0.42, 0.45], border: 8 },
  { name: "whole-scaled", ofSource: 1, ofComposite: 0.3, at: [0.3, 0.62], border: 6 },
];

/** Sticker area as a share of the photo. */
const STICKERS = [0.08, 0.2, 0.3] as const;

const memePath = (base: string) => `${COMPOSITE_DIR}${base}--meme-text.jpg`;
const compositePath = (src: string, bg: string, style: string) => `${COMPOSITE_DIR}${src}-on-${bg}--${style}.jpg`;
const stickerPath = (base: string, share: number) => `${COMPOSITE_DIR}${base}--sticker-${Math.round(share * 100)}.jpg`;
const original = (slug: string) => `${ORIGINALS_DIR}${slug}.jpg`;

async function composite(src: string, bg: string, s: CompositeStyle): Promise<Buffer> {
  const W = 1000;
  const background = await sharp(await readFile(original(bg))).resize({ width: W }).toBuffer({ resolveWithObject: true });
  const H = background.info.height;
  const source = sharp(await readFile(original(src)));
  const { width: sw, height: sh } = await source.metadata();
  // A crop with the source's aspect ratio, a third of the way in from the top left.
  const side = Math.sqrt(s.ofSource);
  const cw = Math.round(sw * side);
  const ch = Math.round(sh * side);
  const crop = source.extract({ left: Math.round((sw - cw) / 3), top: Math.round((sh - ch) / 3), width: cw, height: ch });
  const scale = Math.sqrt((s.ofComposite * W * H) / (cw * ch));
  const ew = Math.round(cw * scale);
  const eh = Math.round(ch * scale);
  let element = await crop.resize(ew, eh).toBuffer();
  if (s.border) element = await sharp(element).extend({ top: s.border, bottom: s.border, left: s.border, right: s.border, background: "#fff" }).toBuffer();
  const { width: fw, height: fh } = await sharp(element).metadata();
  const left = Math.min(W - fw, Math.max(0, Math.round(s.at[0] * W - fw / 2)));
  const top = Math.min(H - fh, Math.max(0, Math.round(s.at[1] * H - fh / 2)));
  return sharp(background.data).composite([{ input: element, left, top }]).jpeg({ quality: 85 }).toBuffer();
}

async function sticker(base: string, share: number): Promise<Buffer> {
  const img = sharp(await readFile(original(base)));
  const { width, height } = await img.metadata();
  const w = Math.round(Math.sqrt(share * width * height * 1.6));
  const h = Math.round((share * width * height) / w);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="${w}" height="${h}" rx="${Math.round(h / 5)}" fill="#ffd60a"/>
    <text x="50%" y="58%" text-anchor="middle" dominant-baseline="middle" font-family="${FONT}" font-weight="bold"
      font-size="${Math.round(h / 3.2)}" fill="#111">WOW!</text></svg>`;
  return img
    .composite([{ input: Buffer.from(svg), left: Math.round(width * 0.55 - w / 2), top: Math.round(height * 0.6 - h / 2) }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** Classic meme lettering over the photo: white bold capitals with a black outline, top and bottom. */
async function memeText(base: string): Promise<Buffer> {
  const img = sharp(await readFile(original(base)));
  const { width, height } = await img.metadata();
  const size = Math.round(width / 11);
  const line = (y: number, text: string) =>
    `<text x="50%" y="${y}" text-anchor="middle" font-family="Impact, ${FONT}" font-weight="bold" font-size="${size}" fill="#fff" stroke="#000" stroke-width="${Math.max(2, Math.round(size / 14))}" paint-order="stroke">${text}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${line(Math.round(size * 1.1), "NOBODY IS TALKING")}${line(height - Math.round(size * 0.4), "ABOUT THIS")}</svg>`;
  return img.composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 85 }).toBuffer();
}

export async function makeComposites(): Promise<void> {
  await mkdir(COMPOSITE_DIR, { recursive: true });
  for (const [src, bg] of COMPOSITES) {
    for (const s of STYLES) await writeFile(compositePath(src, bg, s.name), await composite(src, bg, s));
  }
  for (const base of BASES) {
    for (const share of STICKERS) await writeFile(stickerPath(base, share), await sticker(base, share));
    await writeFile(memePath(base), await memeText(base));
  }
}

export function compositePairs(): ReportedPair[] {
  const pairs: ReportedPair[] = [];
  for (const [src, bg] of COMPOSITES) {
    for (const s of STYLES) {
      const inset = s.ofSource === 1;
      pairs.push({
        category: inset ? "+ whole photo inset in another photo" : "- composite vs the source of its pasted element",
        expected: inset,
        viral: original(src),
        candidate: compositePath(src, bg, s.name),
      });
      pairs.push({ category: "  composite vs its background photo (edited copy, not counted)", expected: null, viral: original(bg), candidate: compositePath(src, bg, s.name) });
    }
  }
  for (const base of BASES) {
    for (const share of STICKERS) {
      pairs.push({ category: `+ sticker over ${Math.round(share * 100)}% of the photo`, expected: true, viral: stickerPath(base, share), candidate: original(base) });
    }
    pairs.push({ category: "+ meme text over the photo", expected: true, viral: memePath(base), candidate: original(base) });
  }
  return pairs;
}

if (import.meta.url === `file://${process.argv[1]}`) await makeComposites();
