/**
 * Generates the synthetic copies the matcher is evaluated on into
 * test-images/generated (git-ignored). Each transform mimics something that
 * happens to a viral image between re-uploads. Output is deterministic for a
 * given sharp version and font set. Run: npm run transforms
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp, { type Sharp } from "sharp";
import { BASES, GENERATED_DIR, ORIGINALS_DIR } from "./corpus.ts";

/** Same text on every base, so caption-vs-caption pairs are a shared-text negative. */
const CAPTION = "THEY DIDN'T SHOW THIS ON THE NEWS";
const FONT = "DejaVu Sans, Liberation Sans, Arial, Helvetica, sans-serif";

interface Transform {
  name: string;
  ext: "jpg" | "png" | "webp";
  description: string;
  apply(img: Buffer): Promise<Buffer>;
}

async function size(img: Buffer): Promise<{ width: number; height: number }> {
  const m = await sharp(img).metadata();
  return { width: m.width, height: m.height };
}

const jpeg = (s: Sharp, quality = 85) => s.jpeg({ quality }).toBuffer();
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/'/g, "&apos;");

async function captionBar(img: Buffer): Promise<Buffer> {
  const { width, height } = await size(img);
  const barH = Math.round(width * 0.16);
  const fontSize = Math.round(width / 27);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${barH}">
    <rect width="100%" height="100%" fill="#fff"/>
    <text x="50%" y="58%" text-anchor="middle" dominant-baseline="middle" font-family="${FONT}"
      font-weight="bold" font-size="${fontSize}" fill="#000">${escapeXml(CAPTION)}</text></svg>`;
  return sharp({ create: { width, height: height + barH, channels: 3, background: "#fff" } })
    .composite([
      { input: Buffer.from(svg), top: 0, left: 0 },
      { input: img, top: barH, left: 0 },
    ])
    .png()
    .toBuffer();
}

/** A phone screenshot of a social post: status bar, header, the image, an action row. */
async function screenshot(img: Buffer): Promise<Buffer> {
  const W = 1170;
  const photo = await sharp(img).resize({ width: W }).toBuffer();
  const { height: photoH } = await size(photo);
  const top = 330;
  const H = top + photoH + 260;
  const chrome = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="100%" height="100%" fill="#000"/>
    <text x="70" y="80" font-family="${FONT}" font-weight="bold" font-size="44" fill="#fff">9:41</text>
    <rect x="980" y="50" width="110" height="44" rx="10" fill="none" stroke="#fff" stroke-width="4"/>
    <rect x="988" y="58" width="80" height="28" rx="5" fill="#fff"/>
    <circle cx="110" cy="200" r="54" fill="#3a6ea5"/>
    <text x="190" y="190" font-family="${FONT}" font-weight="bold" font-size="40" fill="#fff">Daily Viral Clips</text>
    <text x="190" y="240" font-family="${FONT}" font-size="36" fill="#8b98a5">@dailyviralclips · 2h</text>
    <text x="50" y="305" font-family="${FONT}" font-size="40" fill="#fff">Unreal scenes from today. Share before it's deleted</text>
    <g fill="#8b98a5" font-family="${FONT}" font-size="36">
      <circle cx="90" cy="${top + photoH + 90}" r="24" fill="none" stroke="#8b98a5" stroke-width="4"/>
      <text x="135" y="${top + photoH + 103}">1.2K</text>
      <path d="M330 ${top + photoH + 70} l30 30 l-30 30 z"/>
      <text x="385" y="${top + photoH + 103}">8.4K</text>
      <path d="M610 ${top + photoH + 75} q25 -25 50 0 q25 -25 50 0 l-50 55 z"/>
      <text x="735" y="${top + photoH + 103}">31K</text>
      <rect x="930" y="${top + photoH + 70}" width="44" height="44" rx="6" fill="none" stroke="#8b98a5" stroke-width="4"/>
    </g>
    <rect y="${H - 110}" width="${W}" height="2" fill="#2f3336"/>
    <circle cx="190" cy="${H - 55}" r="22" fill="#fff"/><circle cx="460" cy="${H - 55}" r="22" fill="#8b98a5"/>
    <circle cx="730" cy="${H - 55}" r="22" fill="#8b98a5"/><circle cx="1000" cy="${H - 55}" r="22" fill="#8b98a5"/></svg>`;
  // sharp resizes before it composites, so the halving needs its own pass.
  const full = await sharp(Buffer.from(chrome)).composite([{ input: photo, top, left: 0 }]).png().toBuffer();
  return sharp(full).resize({ width: Math.round(W / 2) }).png().toBuffer();
}

/** A different app's screenshot: light forum layout, photo inset with margins, longer text block. */
async function screenshotLight(img: Buffer): Promise<Buffer> {
  const W = 1080;
  const margin = 48;
  const photo = await sharp(img).resize({ width: W - 2 * margin }).toBuffer();
  const { height: photoH } = await size(photo);
  const top = 470;
  const H = top + photoH + 200;
  const chrome = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="100%" height="100%" fill="#fff"/>
    <rect width="100%" height="140" fill="#ff4500"/>
    <text x="48" y="95" font-family="${FONT}" font-weight="bold" font-size="50" fill="#fff">r/OldSchoolCool</text>
    <text x="48" y="215" font-family="${FONT}" font-size="34" fill="#576f76">Posted by u/throwaway_8812 · 5d</text>
    <text x="48" y="290" font-family="${FONT}" font-weight="bold" font-size="44" fill="#1a1a1b">Found this old photo in my grandfather's</text>
    <text x="48" y="350" font-family="${FONT}" font-weight="bold" font-size="44" fill="#1a1a1b">collection, nobody believes me</text>
    <text x="48" y="420" font-family="${FONT}" font-size="32" fill="#576f76">OC · 14.2k upvotes · 96% upvoted</text>
    <g font-family="${FONT}" font-size="34" fill="#576f76">
      <path d="M70 ${top + photoH + 110} l25 -35 l25 35 z"/>
      <text x="140" y="${top + photoH + 112}">14.2k</text>
      <rect x="340" y="${top + photoH + 75}" width="50" height="40" rx="8" fill="none" stroke="#576f76" stroke-width="4"/>
      <text x="410" y="${top + photoH + 112}">2.1k Comments</text>
      <text x="800" y="${top + photoH + 112}">Share</text>
    </g></svg>`;
  const full = await sharp(Buffer.from(chrome)).composite([{ input: photo, top, left: margin }]).png().toBuffer();
  return sharp(full).resize({ width: Math.round(W * 0.6) }).jpeg({ quality: 80 }).toBuffer();
}

/**
 * A text post rendered as an image, with an optional small photo below the
 * text. Two posts that share the template and text but carry different
 * thumbnails are a negative that perceptual hashes alone cannot reject.
 */
async function textPost(thumb: Buffer | null): Promise<Buffer> {
  const W = 1080;
  const H = 1350;
  const lines = [
    "Update from the harbour: the water came",
    "up faster than anyone expected tonight.",
    "Several streets near the old market are",
    "closed and crews are asking people to",
    "stay away from the seawall until morning.",
    "We will keep this thread updated as we",
    "hear more from the city.",
  ];
  const card = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="100%" height="100%" fill="#fff"/>
    <circle cx="100" cy="110" r="44" fill="#0f766e"/>
    <text x="170" y="100" font-family="${FONT}" font-weight="bold" font-size="40" fill="#0f172a">Harbor City Desk</text>
    <text x="170" y="148" font-family="${FONT}" font-size="32" fill="#64748b">@harborcitydesk · 1h</text>
    ${lines.map((l, i) => `<text x="60" y="${260 + i * 68}" font-family="${FONT}" font-size="40" fill="#0f172a">${escapeXml(l)}</text>`).join("")}
    <text x="60" y="${H - 70}" font-family="${FONT}" font-size="32" fill="#64748b">812 reposts   2.4K likes</text></svg>`;
  const layers = thumb ? [{ input: await sharp(thumb).resize(280, 200, { fit: "cover" }).toBuffer(), left: 60, top: 820 }] : [];
  return sharp(Buffer.from(card)).composite(layers).jpeg({ quality: 85 }).toBuffer();
}

export const TEXT_ONLY_POST = `${GENERATED_DIR}text-only-post.jpg`;
export const TEXT_ONLY_REUPLOAD = `${GENERATED_DIR}text-only-post--reupload.jpg`;
export const textPostThumbPath = (base: string) => `${GENERATED_DIR}${base}--text-post-thumb.jpg`;

export const TRANSFORMS: readonly Transform[] = [
  {
    name: "recompress-q20",
    ext: "jpg",
    description: "JPEG re-encode at quality 20",
    apply: (img) => jpeg(sharp(img), 20),
  },
  {
    name: "resize-50",
    ext: "jpg",
    description: "downscaled to 50%",
    apply: async (img) => jpeg(sharp(img).resize({ width: Math.round((await size(img)).width / 2) })),
  },
  {
    name: "crop-60",
    ext: "jpg",
    description: "off-centre crop keeping 60% of each side",
    apply: async (img) => {
      const { width, height } = await size(img);
      return jpeg(
        sharp(img).extract({
          left: Math.round(width * 0.25),
          top: Math.round(height * 0.15),
          width: Math.round(width * 0.6),
          height: Math.round(height * 0.6),
        }),
      );
    },
  },
  {
    name: "border-white",
    ext: "jpg",
    description: "white border, 8% of the width on every side",
    apply: async (img) => {
      const pad = Math.round((await size(img)).width * 0.08);
      return jpeg(sharp(img).extend({ top: pad, bottom: pad, left: pad, right: pad, background: "#fff" }));
    },
  },
  {
    name: "letterbox-black",
    ext: "jpg",
    description: "black bars to 9:16 (landscape) or 1:1 (portrait), as reels and stories do",
    apply: async (img) => {
      const { width, height } = await size(img);
      if (width >= height) {
        const pad = Math.round((width * 16) / 9 - height) / 2;
        return jpeg(sharp(img).extend({ top: Math.floor(pad), bottom: Math.ceil(pad), background: "#000" }));
      }
      const pad = (height - width) / 2;
      return jpeg(sharp(img).extend({ left: Math.floor(pad), right: Math.ceil(pad), background: "#000" }));
    },
  },
  {
    name: "caption-bar",
    ext: "jpg",
    description: "meme-style white caption bar with bold text added on top",
    apply: async (img) => jpeg(sharp(await captionBar(img))),
  },
  {
    name: "screenshot",
    ext: "png",
    description: "phone screenshot of a social post (status bar, header, action row), halved",
    apply: screenshot,
  },
  {
    name: "screenshot-light",
    ext: "jpg",
    description: "a second app's screenshot (light forum layout, inset photo, long title), 60% and JPEG q80",
    apply: screenshotLight,
  },
  {
    name: "rotate-3",
    ext: "jpg",
    description: "rotated 3 degrees, corners filled white",
    apply: (img) => jpeg(sharp(img).rotate(3, { background: "#fff" })),
  },
  {
    name: "webp-q50",
    ext: "webp",
    description: "WebP at quality 50, scaled to 75%",
    apply: async (img) =>
      sharp(img)
        .resize({ width: Math.round((await size(img)).width * 0.75) })
        .webp({ quality: 50 })
        .toBuffer(),
  },
  {
    name: "exif-orientation",
    ext: "jpg",
    description: "pixels stored rotated 90 degrees with EXIF Orientation=6, upright only if EXIF is honoured",
    apply: async (img) => {
      const rotated = await sharp(img).rotate(270).toBuffer();
      return sharp(rotated).withMetadata({ orientation: 6 }).jpeg({ quality: 85 }).toBuffer();
    },
  },
  {
    name: "png-alpha",
    ext: "png",
    description: "RGBA PNG with a fully transparent margin, must flatten to white",
    apply: async (img) => {
      const pad = Math.round((await size(img)).width * 0.06);
      return sharp(img)
        .ensureAlpha()
        .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer();
    },
  },
  {
    name: "chain",
    ext: "jpg",
    description: "two re-uploads: 80% crop, caption bar, JPEG q40, then 60% downscale and JPEG q60",
    apply: async (img) => {
      const { width, height } = await size(img);
      const cropped = await sharp(img)
        .extract({ left: Math.round(width * 0.1), top: Math.round(height * 0.05), width: Math.round(width * 0.8), height: Math.round(height * 0.8) })
        .toBuffer();
      const captioned = await jpeg(sharp(await captionBar(cropped)), 40);
      return jpeg(sharp(captioned).resize({ width: Math.round((await size(captioned)).width * 0.6) }), 60);
    },
  },
];

export function generatedPath(base: string, t: Pick<Transform, "name" | "ext">): string {
  return `${GENERATED_DIR}${base}--${t.name}.${t.ext}`;
}

export async function makeTransforms(log = false): Promise<void> {
  await mkdir(GENERATED_DIR, { recursive: true });
  for (const base of BASES) {
    const img = await readFile(`${ORIGINALS_DIR}${base}.jpg`);
    for (const t of TRANSFORMS) {
      const out = await t.apply(img);
      await writeFile(generatedPath(base, t), out);
      if (log) console.log(`${base}--${t.name}.${t.ext}  ${(out.length / 1024).toFixed(0)} KB`);
    }
    await writeFile(textPostThumbPath(base), await textPost(img));
  }
  const post = await textPost(null);
  await writeFile(TEXT_ONLY_POST, post);
  const { width } = await size(post);
  await writeFile(TEXT_ONLY_REUPLOAD, await jpeg(sharp(post).resize({ width: Math.round(width * 0.7) }), 60));
}

if (import.meta.url === `file://${process.argv[1]}`) await makeTransforms(true);
