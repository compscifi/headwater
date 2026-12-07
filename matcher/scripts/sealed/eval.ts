/**
 * Runs the matcher on the sealed held-out corpus and prints its confusion
 * table. Report the result; never change a threshold because of it.
 * Run: npm run sealed:fetch (once), then npm run sealed:eval
 * (add -- --generate to render the transforms without running the matcher).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { comparePrepared, MATCH_CONFIG, prepareImage, type MatchDetails, type PreparedImage } from "../../src/index.ts";
import { platform } from "../platform.ts";
import { SEALED_BASES, SEALED_DIR, SEALED_HARD_NEGATIVES, SEALED_VIDEOS } from "./corpus.ts";

const GEN = `${SEALED_DIR}generated/`;
const SANS = "Inter, IBM Plex Sans, Roboto, DejaVu Sans, sans-serif";
const SERIF = "Playfair Display, Merriweather, DejaVu Serif, serif";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/'/g, "&apos;");
const dims = async (b: Buffer) => {
  const m = await sharp(b).metadata();
  return { w: m.width, h: m.height };
};
const svg = (w: number, h: number, body: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);

async function rounded(img: Buffer, width: number, radius: number): Promise<{ buf: Buffer; h: number }> {
  const photo = await sharp(img).resize({ width }).png().toBuffer();
  const { h } = await dims(photo);
  const mask = svg(width, h, `<rect width="${width}" height="${h}" rx="${radius}" ry="${radius}"/>`);
  return { buf: await sharp(photo).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer(), h };
}

/** Dark-theme microblog screenshot; the same chrome around any photo. */
async function darkScreenshot(img: Buffer): Promise<Buffer> {
  const W = 1179;
  const { buf, h } = await rounded(img, W - 64, 28);
  const top = 360;
  const H = top + h + 300;
  const chrome = svg(W, H, `<rect width="100%" height="100%" fill="#000"/>
    <text x="64" y="84" font-family="${SANS}" font-weight="600" font-size="44" fill="#fff">21:14</text>
    <circle cx="96" cy="210" r="44" fill="#1d9bf0"/>
    <text x="164" y="200" font-family="${SANS}" font-weight="700" font-size="40" fill="#e7e9ea">Storm Watch Live</text>
    <text x="164" y="250" font-family="${SANS}" font-size="36" fill="#71767b">@stormwatchlive · 3h</text>
    <text x="32" y="330" font-family="${SANS}" font-size="40" fill="#e7e9ea">${esc("This is happening right now. Stay safe out there")}</text>
    <text x="64" y="${top + h + 110}" font-family="${SANS}" font-size="36" fill="#71767b">1,204    18.6K    92K    4.1M</text>
    <rect y="${H - 120}" width="${W}" height="2" fill="#2f3336"/>`);
  const full = await sharp(chrome).composite([{ input: buf, top, left: 32 }]).png().toBuffer();
  return sharp(full).resize({ width: Math.round(W / 2) }).jpeg({ quality: 75 }).toBuffer();
}

/** Square quote card: big shared quote text, small photo in the corner. */
async function quoteCard(img: Buffer): Promise<Buffer> {
  const S = 1080;
  const photo = await sharp(img).resize(240, 240, { fit: "cover" }).toBuffer();
  const lines = ["“Nobody is telling you", "the truth about what", "happened here today.”"];
  const card = svg(S, S, `<rect width="100%" height="100%" fill="#f4efe6"/>
    ${lines.map((l, i) => `<text x="80" y="${260 + i * 110}" font-family="${SERIF}" font-weight="700" font-size="84" fill="#1b1b1b">${esc(l)}</text>`).join("")}
    <text x="80" y="760" font-family="${SANS}" font-size="38" fill="#6b6257">— The Daily Ledger</text>
    <rect x="80" y="980" width="320" height="6" fill="#c0392b"/>`);
  return sharp(card).composite([{ input: photo, left: S - 320, top: S - 320 }]).jpeg({ quality: 85 }).toBuffer();
}

/** Branded frame: thick dark border with a logo bar and a caption, photo in the window. */
async function brandedFrame(img: Buffer): Promise<Buffer> {
  const W = 1080;
  const H = 1350;
  const photo = await sharp(img).resize(1000, 760, { fit: "cover" }).toBuffer();
  const frame = svg(W, H, `<rect width="100%" height="100%" fill="#111827"/>
    <rect x="40" y="40" width="160" height="70" rx="8" fill="#dc2626"/>
    <text x="62" y="92" font-family="${SANS}" font-weight="800" font-size="44" fill="#fff">NEWS</text>
    <text x="230" y="92" font-family="${SANS}" font-weight="600" font-size="40" fill="#f9fafb">Network 24</text>
    <text x="40" y="1050" font-family="${SANS}" font-weight="800" font-size="64" fill="#fff">UNBELIEVABLE SCENES</text>
    <text x="40" y="1130" font-family="${SANS}" font-size="44" fill="#d1d5db">Footage shared thousands of times today</text>
    <text x="40" y="1290" font-family="${SANS}" font-size="34" fill="#9ca3af">network24.example  |  follow for more</text>`);
  return sharp(frame).composite([{ input: photo, left: 40, top: 150 }]).jpeg({ quality: 82 }).toBuffer();
}

interface Transform {
  name: string;
  /** "stress": a real copy that the README does not promise to confirm; a miss is reported, not counted. */
  kind: "core" | "stress";
  apply(img: Buffer, others: Buffer[]): Promise<Buffer>;
}

const TRANSFORMS: readonly Transform[] = [
  { name: "dark-screenshot", kind: "core", apply: darkScreenshot },
  {
    name: "story-sticker",
    kind: "core",
    apply: async (img) => {
      const photo = await sharp(img).resize({ width: 1080 }).toBuffer();
      const { h } = await dims(photo);
      const top = Math.round((1920 - h) / 2);
      const bg = svg(1080, 1920, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b2f63"/><stop offset="1" stop-color="#0f172a"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`);
      const sticker = svg(300, 130, `<rect width="300" height="130" rx="30" fill="#facc15"/><text x="150" y="90" text-anchor="middle" font-family="${SANS}" font-weight="800" font-size="72" fill="#111">omg!!</text>`);
      return sharp(bg)
        .composite([{ input: photo, top, left: 0 }, { input: sticker, top: top + 40, left: 1080 - 340 }])
        .jpeg({ quality: 80 })
        .toBuffer();
    },
  },
  { name: "thumb-320-q60", kind: "core", apply: (img) => sharp(img).resize(320, 320, { fit: "inside" }).jpeg({ quality: 60 }).toBuffer() },
  { name: "grey-webp-q30", kind: "core", apply: (img) => sharp(img).grayscale().webp({ quality: 30 }).toBuffer() },
  {
    name: "crop-left-half",
    kind: "core",
    apply: async (img) => {
      const { w, h } = await dims(img);
      return sharp(img).extract({ left: 0, top: Math.round(h * 0.1), width: Math.round(w * 0.5), height: Math.round(h * 0.8) }).jpeg({ quality: 85 }).toBuffer();
    },
  },
  { name: "crop-4x5", kind: "core", apply: (img) => sharp(img).resize(1080, 1350, { fit: "cover" }).jpeg({ quality: 85 }).toBuffer() },
  {
    name: "sharpen-contrast",
    kind: "core",
    apply: (img) => sharp(img).sharpen({ sigma: 1.5 }).linear(1.3, -30).modulate({ saturation: 1.3 }).jpeg({ quality: 85 }).toBuffer(),
  },
  {
    name: "news-lower-third",
    kind: "core",
    apply: async (img) => {
      const { w, h } = await dims(img);
      const barH = Math.round(h * 0.16);
      const fs = Math.round(barH * 0.38);
      const overlay = svg(w, h, `<rect x="0" y="${h - barH}" width="${w}" height="${barH}" fill="#0b1220" fill-opacity="0.85"/>
        <rect x="${Math.round(w * 0.03)}" y="${h - barH + Math.round(barH * 0.22)}" width="${Math.round(w * 0.2)}" height="${Math.round(barH * 0.56)}" fill="#dc2626"/>
        <text x="${Math.round(w * 0.045)}" y="${h - barH + Math.round(barH * 0.64)}" font-family="${SANS}" font-weight="800" font-size="${fs}" fill="#fff">BREAKING</text>
        <text x="${Math.round(w * 0.26)}" y="${h - barH + Math.round(barH * 0.64)}" font-family="${SANS}" font-weight="600" font-size="${fs}" fill="#fff">LIVE: scenes from the ground</text>
        <rect x="${Math.round(w * 0.03)}" y="${Math.round(h * 0.04)}" width="${Math.round(w * 0.1)}" height="${Math.round(w * 0.1)}" rx="12" fill="#fff" fill-opacity="0.9"/>
        <text x="${Math.round(w * 0.08)}" y="${Math.round(h * 0.04 + w * 0.065)}" text-anchor="middle" font-family="${SANS}" font-weight="800" font-size="${Math.round(w * 0.04)}" fill="#dc2626">N24</text>`);
      return sharp(img).composite([{ input: overlay }]).jpeg({ quality: 82 }).toBuffer();
    },
  },
  {
    name: "shear-5",
    kind: "core",
    apply: (img) => sharp(img).affine([[1, 0.05], [0, 1]], { background: "#fff" }).jpeg({ quality: 85 }).toBuffer(),
  },
  {
    name: "chain-3-reuploads",
    kind: "core",
    apply: async (img) => {
      const { w, h } = await dims(img);
      const s1 = await sharp(img).extract({ left: Math.round(w * 0.04), top: Math.round(h * 0.04), width: Math.round(w * 0.92), height: Math.round(h * 0.92) }).jpeg({ quality: 55 }).toBuffer();
      const d1 = await dims(s1);
      const pad = Math.round(d1.w * 0.06);
      const head = Math.round(d1.w * 0.12);
      const card = svg(d1.w + 2 * pad, d1.h + pad + head, `<rect width="100%" height="100%" fill="#fff"/><text x="${pad}" y="${Math.round(head * 0.7)}" font-family="${SANS}" font-weight="700" font-size="${Math.round(head * 0.4)}" fill="#111">${esc("saw this on another site")}</text>`);
      const s2 = await sharp(card).composite([{ input: s1, top: head, left: pad }]).jpeg({ quality: 70 }).toBuffer();
      const d2 = await dims(s2);
      const s3 = await sharp(s2).resize({ width: Math.round(d2.w * 0.7) }).jpeg({ quality: 45 }).toBuffer();
      return sharp(s3).webp({ quality: 60 }).toBuffer();
    },
  },
  {
    name: "collage-2x2",
    kind: "stress",
    apply: async (img, others) => {
      const tiles = await Promise.all([img, ...others.slice(0, 3)].map((b) => sharp(b).resize(540, 540, { fit: "cover" }).toBuffer()));
      return sharp({ create: { width: 1080, height: 1080, channels: 3, background: "#fff" } })
        .composite(tiles.map((t, i) => ({ input: t, left: (i % 2) * 540, top: Math.floor(i / 2) * 540 })))
        .jpeg({ quality: 82 })
        .toBuffer();
    },
  },
  { name: "quote-card", kind: "stress", apply: quoteCard },
  { name: "branded-frame", kind: "core", apply: brandedFrame },
];

type Expect = "match" | "differ" | "stress";
interface Pair {
  category: string;
  expect: Expect;
  a: string;
  b: string;
}

const orig = (slug: string) => `${SEALED_DIR}${slug}.jpg`;
const gen = (slug: string, t: string) => `${GEN}${slug}__${t}.jpg`;

async function buildPairs(): Promise<Pair[]> {
  await mkdir(GEN, { recursive: true });
  const pairs: Pair[] = [];
  const bases = [...SEALED_BASES];
  const originals = new Map<string, Buffer>();
  for (const b of bases) originals.set(b, await readFile(orig(b)));
  for (const [i, base] of bases.entries()) {
    const others = [1, 2, 3].map((k) => originals.get(bases[(i + k) % bases.length]!)!);
    for (const t of TRANSFORMS) {
      await writeFile(gen(base, t.name), await t.apply(originals.get(base)!, others));
      const expect: Expect = t.kind === "stress" ? "stress" : "match";
      pairs.push({ category: `+ ${t.name}`, expect, a: orig(base), b: gen(base, t.name) });
      pairs.push({ category: `+ ${t.name}`, expect, a: gen(base, t.name), b: orig(base) });
    }
  }
  for (const [i, base] of bases.entries()) {
    const other = bases[(i + 1) % bases.length]!;
    for (const t of TRANSFORMS) {
      if (t.name === "collage-2x2") continue; // the collage contains the next photos on purpose
      pairs.push({ category: "- transform vs other photo", expect: "differ", a: gen(base, t.name), b: orig(other) });
    }
  }
  for (const [a, b] of SEALED_HARD_NEGATIVES) {
    pairs.push({ category: "- same event, other photo", expect: "differ", a: orig(a), b: orig(b) });
    pairs.push({ category: "- same event, other photo", expect: "differ", a: orig(b), b: orig(a) });
  }
  for (const v of SEALED_VIDEOS) {
    const [t0, ...rest] = v.times;
    for (const t of rest) {
      const cat = `- fixed camera, ${t - t0!} s apart`;
      pairs.push({ category: cat, expect: "differ", a: orig(`${v.slug}-${t0}`), b: orig(`${v.slug}-${t}`) });
      pairs.push({ category: cat, expect: "differ", a: orig(`${v.slug}-${t}`), b: orig(`${v.slug}-${t0}`) });
    }
    const second = `${v.slug}-${rest[0]}`;
    await writeFile(gen(second, "reupload"), await sharp(await readFile(orig(second))).resize({ width: 640 }).jpeg({ quality: 40 }).toBuffer());
    pairs.push({ category: "- fixed camera frame, re-uploaded", expect: "differ", a: orig(`${v.slug}-${t0}`), b: gen(second, "reupload") });
  }
  for (const name of ["quote-card", "branded-frame", "dark-screenshot"]) {
    for (const [x, y] of [["kilauea-night", "iceland-eruption"], ["quake-3", "cars-floating"], ["stadium-1", "shark"]] as const) {
      pairs.push({ category: `- same ${name}, other photo`, expect: "differ", a: gen(x, name), b: gen(y, name) });
    }
  }
  return pairs;
}

async function main(): Promise<void> {
  const pairs = await buildPairs();
  if (process.argv.includes("--generate")) {
    console.log(`generated transforms; ${pairs.length} pairs (matcher not run)`);
    return;
  }
  const cache = new Map<string, Promise<PreparedImage>>();
  const prep = (p: string) => cache.get(p) ?? (cache.set(p, readFile(p).then(prepareImage)), cache.get(p)!);
  const rows: (Pair & { d: MatchDetails })[] = [];
  for (const p of pairs) rows.push({ ...p, d: await comparePrepared(await prep(p.a), await prep(p.b)) });

  const cats = [...new Set(rows.map((r) => r.category))];
  console.log(`config ${MATCH_CONFIG.version}, sealed held-out corpus, ${rows.length} directed pairs; ${platform()}\n`);
  console.log(`${"category".padEnd(38)} ${"n".padStart(3)} ${"TP".padStart(3)} ${"FN".padStart(3)} ${"TN".padStart(3)} ${"FP".padStart(3)}  verified by`);
  const tot = { tp: 0, fn: 0, tn: 0, fp: 0, stressHit: 0, stressN: 0 };
  for (const c of cats) {
    const rs = rows.filter((r) => r.category === c);
    const pos = rs[0]!.expect !== "differ";
    const v = rs.filter((r) => r.d.verified).length;
    const by = [...new Set(rs.filter((r) => r.d.verified).map((r) => r.d.method))].join(",");
    const stress = rs[0]!.expect === "stress";
    if (stress) {
      tot.stressHit += v;
      tot.stressN += rs.length;
    } else if (pos) {
      tot.tp += v;
      tot.fn += rs.length - v;
    } else {
      tot.fp += v;
      tot.tn += rs.length - v;
    }
    const label = stress ? `${c} (stress)` : c;
    console.log(`${label.padEnd(38)} ${String(rs.length).padStart(3)} ${(pos ? String(v) : ".").padStart(3)} ${(pos ? String(rs.length - v) : ".").padStart(3)} ${(pos ? "." : String(rs.length - v)).padStart(3)} ${(pos ? "." : String(v)).padStart(3)}  ${by}`);
  }
  const prec = tot.tp / Math.max(1, tot.tp + tot.fp);
  const rec = tot.tp / Math.max(1, tot.tp + tot.fn);
  console.log(`\nTOTAL (core) TP ${tot.tp} FN ${tot.fn} TN ${tot.tn} FP ${tot.fp}; precision ${(prec * 100).toFixed(1)}%, recall ${(rec * 100).toFixed(1)}%, FP rate ${((tot.fp / Math.max(1, tot.fp + tot.tn)) * 100).toFixed(1)}%`);
  console.log(`stress positives verified: ${tot.stressHit}/${tot.stressN}`);
  for (const r of rows) {
    const wrong = (r.expect === "match" && !r.d.verified) || (r.expect === "differ" && r.d.verified);
    if (wrong) console.log(`${r.expect === "match" ? "FN" : "FP"} ${r.category}: ${r.a.split("/").pop()} vs ${r.b.split("/").pop()} | ${r.d.reason}`);
  }
  await writeFile(`${SEALED_DIR}results.json`, JSON.stringify(rows.map(({ d, ...p }) => ({ ...p, ...d, keypoints: undefined })), null, 1));
}

await main();
