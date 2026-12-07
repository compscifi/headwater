/**
 * Identical-chrome negatives: one account's posts, screenshotted in the same
 * app, each with a different photo (and usually different text). Three
 * layouts (a microblog thread, a full-bleed photo feed, a forum card), light
 * and dark themes, several photo heights and offsets. Every screenshot is
 * also a positive against its own original. Written to
 * test-images/generated/chrome/ (git-ignored). Run: npm run transforms
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { GENERATED_DIR, HARD_NEGATIVES, ORIGINALS_DIR } from "./corpus.ts";

const FONT = "DejaVu Sans, Liberation Sans, Arial, Helvetica, sans-serif";
const W = 750;
const H = 1334;
export const CHROME_DIR = `${GENERATED_DIR}chrome/`;

/** Photos that get a post in every configuration; the hard negatives' partners come along. */
export const CHROME_PHOTOS = [
  "flood-aerial-a",
  "flood-aerial-b",
  "flood-street",
  "bike-protest-a",
  "bike-protest-b",
  "eiffel-lightning",
  "lighthouse",
  "market-a",
  "market-b",
] as const;

const BODIES: Record<(typeof CHROME_PHOTOS)[number], string[]> = {
  "flood-aerial-a": ["Whole neighbourhood under water this", "morning. Drone shot from a reader."],
  "flood-aerial-b": ["Second pass over the same streets an", "hour later, the water is still rising."],
  "flood-street": ["Cars stranded on 5th, do not drive", "through this, it is deeper than it looks."],
  "bike-protest-a": ["Huge turnout for the ride downtown,", "thousands on bikes by noon."],
  "bike-protest-b": ["The crowd at the bridge just now.", "Police say the route stays closed."],
  "eiffel-lightning": ["Lightning hits the tower tonight.", "Caught it on the first try."],
  lighthouse: ["Calm before the storm at the point.", "Ferries cancelled after 6 pm."],
  "market-a": ["Morning market is packed even in the", "rain. Prices up again this week."],
  "market-b": ["Fruit stalls along the river road,", "same market, two streets over."],
};
const SHARED_BODY = ["Sent in by a follower. Share so people", "know what is happening right now."];

export interface ChromeConfig {
  layout: "thread" | "photo-feed" | "forum";
  theme: "light" | "dark";
  /** Photo height in the 750 x 1334 screenshot. */
  photoH: number;
  /** Body text lines above the photo, which moves it down (thread and forum). */
  lines: number;
  /** Every post in this configuration carries the same text. */
  sameText: boolean;
}

export const CHROME_CONFIGS: readonly ChromeConfig[] = [
  ...([260, 340, 430, 520, 610] as const).flatMap((photoH, i) =>
    (["light", "dark"] as const).map((theme) => ({ layout: "thread" as const, theme, photoH, lines: 1 + (i % 3), sameText: i % 2 === 1 })),
  ),
  ...([420, 560, 750, 880] as const).flatMap((photoH, i) =>
    (["light", "dark"] as const).map((theme) => ({ layout: "photo-feed" as const, theme, photoH, lines: 2, sameText: i % 2 === 0 })),
  ),
  ...([300, 410, 530] as const).flatMap((photoH, i) =>
    (["light", "dark"] as const).map((theme) => ({ layout: "forum" as const, theme, photoH, lines: 1 + (i % 2), sameText: i === 1 })),
  ),
];

export const chromeName = (c: ChromeConfig) => `${c.layout}-${c.theme}-h${c.photoH}-l${c.lines}${c.sameText ? "-sametext" : ""}`;
export const chromePath = (c: ChromeConfig, photo: string) => `${CHROME_DIR}${chromeName(c)}--${photo}.jpg`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

interface Palette {
  bg: string;
  card: string;
  fg: string;
  sub: string;
  line: string;
  accent: string;
}

const PALETTES: Record<ChromeConfig["layout"], Record<ChromeConfig["theme"], Palette>> = {
  thread: {
    light: { bg: "#ffffff", card: "#ffffff", fg: "#14171a", sub: "#657786", line: "#e1e8ed", accent: "#1d9bf0" },
    dark: { bg: "#000000", card: "#000000", fg: "#e7e9ea", sub: "#71767b", line: "#2f3336", accent: "#1d9bf0" },
  },
  "photo-feed": {
    light: { bg: "#ffffff", card: "#ffffff", fg: "#262626", sub: "#8e8e8e", line: "#dbdbdb", accent: "#d62976" },
    dark: { bg: "#121212", card: "#121212", fg: "#f5f5f5", sub: "#a8a8a8", line: "#262626", accent: "#d62976" },
  },
  forum: {
    light: { bg: "#dae0e6", card: "#ffffff", fg: "#1c1c1c", sub: "#7c7c7c", line: "#edeff1", accent: "#ff4500" },
    dark: { bg: "#030303", card: "#1a1a1b", fg: "#d7dadc", sub: "#818384", line: "#343536", accent: "#ff4500" },
  },
};

function text(x: number, y: number, s: string, size: number, fill: string, weight = 400): string {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(s)}</text>`;
}

function statusBar(p: Palette): string {
  return `${text(40, 46, "9:41", 28, p.fg, 700)}
    <rect x="648" y="26" width="52" height="24" rx="6" fill="none" stroke="${p.fg}" stroke-width="2"/>
    <rect x="652" y="30" width="38" height="16" rx="3" fill="${p.fg}"/>`;
}

function tabBar(p: Palette, y: number): string {
  const icons = [95, 245, 395, 545, 680].map((cx) => `<circle cx="${cx}" cy="${y + 50}" r="17" fill="none" stroke="${p.fg}" stroke-width="3"/>`).join("");
  return `<rect x="0" y="${y}" width="${W}" height="${H - y}" fill="${p.bg}"/><line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${p.line}" stroke-width="2"/>${icons}`;
}

interface Layout {
  svg: string;
  photo: { left: number; top: number; width: number; height: number; radius: number };
}

function threadLayout(c: ChromeConfig, p: Palette, body: string[]): Layout {
  const textTop = 250;
  const photoTop = textTop + body.length * 44 + 8;
  const metaY = photoTop + c.photoH + 52;
  const svg = `${statusBar(p)}
    <path d="M40 106 l-14 14 l14 14" fill="none" stroke="${p.fg}" stroke-width="3"/>
    ${text(80, 130, "Thread", 34, p.fg, 700)}
    <line x1="0" y1="160" x2="${W}" y2="160" stroke="${p.line}" stroke-width="2"/>
    <circle cx="72" cy="208" r="32" fill="#0e7490"/>${text(58, 220, "R", 32, "#ffffff", 700)}
    ${text(118, 200, "Riverside Alerts", 29, p.fg, 700)}${text(118, 234, "@riversidealerts", 25, p.sub)}
    <rect x="610" y="184" width="104" height="40" rx="20" fill="${p.fg}"/>${text(630, 212, "Follow", 22, p.bg, 700)}
    ${body.map((l, i) => text(40, textTop + 30 + i * 44, l, 30, p.fg)).join("")}
    ${text(40, metaY, "7:52 AM · Aug 14 · 2.3M Views", 25, p.sub)}
    <line x1="0" y1="${metaY + 24}" x2="${W}" y2="${metaY + 24}" stroke="${p.line}" stroke-width="2"/>
    ${text(40, metaY + 70, "4,812 Reposts   1,203 Quotes   38.1K Likes", 25, p.sub)}
    <line x1="0" y1="${metaY + 96}" x2="${W}" y2="${metaY + 96}" stroke="${p.line}" stroke-width="2"/>
    ${tabBar(p, H - 100)}`;
  return { svg, photo: { left: 40, top: photoTop, width: W - 80, height: c.photoH, radius: 26 } };
}

function photoFeedLayout(c: ChromeConfig, p: Palette, body: string[]): Layout {
  const photoTop = 196;
  const rowY = photoTop + c.photoH + 50;
  const svg = `${statusBar(p)}
    ${text(32, 120, "Feed", 40, p.fg, 700)}
    <circle cx="660" cy="108" r="16" fill="none" stroke="${p.fg}" stroke-width="3"/>
    <circle cx="54" cy="166" r="22" fill="${p.accent}"/><circle cx="54" cy="166" r="18" fill="#f59e0b"/>
    ${text(88, 175, "harbourwatch", 25, p.fg, 700)}${text(700, 175, "···", 28, p.fg, 700)}
    <path d="M30 ${rowY - 14} q12 -14 24 0 q12 -14 24 0 l-24 26 z" fill="none" stroke="${p.fg}" stroke-width="3"/>
    <circle cx="124" cy="${rowY - 4}" r="15" fill="none" stroke="${p.fg}" stroke-width="3"/>
    <path d="M168 ${rowY - 18} l30 14 l-30 14 z" fill="none" stroke="${p.fg}" stroke-width="3"/>
    <rect x="690" y="${rowY - 20}" width="24" height="30" fill="none" stroke="${p.fg}" stroke-width="3"/>
    ${text(30, rowY + 48, "18,402 likes", 25, p.fg, 700)}
    ${text(30, rowY + 86, `harbourwatch ${body[0] ?? ""}`, 24, p.fg)}${text(30, rowY + 120, body[1] ?? "", 24, p.fg)}
    ${text(30, rowY + 160, "View all 214 comments", 24, p.sub)}${text(30, rowY + 192, "3 hours ago", 20, p.sub)}
    ${tabBar(p, H - 96)}`;
  return { svg, photo: { left: 0, top: photoTop, width: W, height: c.photoH, radius: 0 } };
}

function forumLayout(c: ChromeConfig, p: Palette, body: string[]): Layout {
  const cardTop = 150;
  const titleTop = cardTop + 92;
  const photoTop = titleTop + body.length * 42 + 6;
  const cardBottom = photoTop + c.photoH + 96;
  const svg = `${statusBar(p)}
    <rect x="0" y="66" width="${W}" height="64" fill="${p.card}"/>
    <circle cx="44" cy="98" r="18" fill="${p.accent}"/>${text(76, 108, "r/CityWeather", 28, p.fg, 700)}
    <rect x="0" y="${cardTop}" width="${W}" height="${cardBottom - cardTop}" fill="${p.card}"/>
    <circle cx="40" cy="${cardTop + 36}" r="16" fill="#46d160"/>
    ${text(66, cardTop + 44, "Posted by u/stormchaser_ed · 6h", 22, p.sub)}
    ${body.map((l, i) => text(24, titleTop + 30 + i * 42, l, 29, p.fg, 700)).join("")}
    <path d="M34 ${cardBottom - 40} l14 -20 l14 20 z" fill="none" stroke="${p.sub}" stroke-width="3"/>
    ${text(72, cardBottom - 34, "9.6k", 24, p.sub, 700)}
    <rect x="200" y="${cardBottom - 58}" width="34" height="28" rx="6" fill="none" stroke="${p.sub}" stroke-width="3"/>
    ${text(246, cardBottom - 34, "731", 24, p.sub, 700)}${text(620, cardBottom - 34, "Share", 24, p.sub, 700)}
    <rect x="0" y="${cardBottom + 14}" width="${W}" height="${H - cardBottom - 14}" fill="${p.card}"/>
    ${text(66, cardBottom + 58, "Posted by u/northside_rain · 7h", 22, p.sub)}
    ${text(24, cardBottom + 104, "Anyone else lose power near the bridge?", 29, p.fg, 700)}
    ${tabBar(p, H - 96)}`;
  return { svg, photo: { left: 16, top: photoTop, width: W - 32, height: c.photoH, radius: 0 } };
}

const LAYOUTS = { thread: threadLayout, "photo-feed": photoFeedLayout, forum: forumLayout } as const;

function bodyFor(c: ChromeConfig, photo: (typeof CHROME_PHOTOS)[number]): string[] {
  const body = c.sameText ? SHARED_BODY : BODIES[photo];
  return c.layout === "photo-feed" ? body : body.slice(0, c.lines).concat(c.lines > 2 ? ["More in the replies."] : []);
}

export async function chromePost(c: ChromeConfig, photo: (typeof CHROME_PHOTOS)[number]): Promise<Buffer> {
  const p = PALETTES[c.layout][c.theme];
  const { svg, photo: box } = LAYOUTS[c.layout](c, p, bodyFor(c, photo));
  const frame = box.radius
    ? `<rect x="${box.left - 1}" y="${box.top - 1}" width="${box.width + 2}" height="${box.height + 2}" rx="${box.radius}" fill="none" stroke="${p.line}" stroke-width="2"/>`
    : "";
  const page = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${p.bg}"/>${svg}${frame}</svg>`;
  let img = sharp(await readFile(`${ORIGINALS_DIR}${photo}.jpg`)).resize(box.width, box.height, { fit: "cover" });
  if (box.radius) {
    const mask = `<svg width="${box.width}" height="${box.height}"><rect width="${box.width}" height="${box.height}" rx="${box.radius - 2}" fill="#fff"/></svg>`;
    img = img.composite([{ input: Buffer.from(mask), blend: "dest-in" }]);
  }
  const layer = await img.png().toBuffer();
  return sharp(Buffer.from(page))
    .composite([{ input: layer, left: box.left, top: box.top }])
    .flatten({ background: p.bg })
    .jpeg({ quality: 85 })
    .toBuffer();
}

const configsFor = (layout?: ChromeConfig["layout"]) => CHROME_CONFIGS.filter((c) => !layout || c.layout === layout);

export async function makeChrome(layout?: ChromeConfig["layout"], log = false): Promise<void> {
  await mkdir(CHROME_DIR, { recursive: true });
  for (const c of configsFor(layout)) {
    for (const photo of CHROME_PHOTOS) {
      const out = await chromePost(c, photo);
      await writeFile(chromePath(c, photo), out);
      if (log) console.log(`${chromeName(c)}--${photo}.jpg  ${(out.length / 1024).toFixed(0)} KB`);
    }
  }
}

export interface ChromePair {
  category: string;
  expected: boolean;
  viral: string;
  candidate: string;
}

/**
 * Per configuration: every pair of different photos in the identical chrome
 * (negatives, including the same-scene hard negatives), and each screenshot
 * against its original (positives).
 */
export function chromePairs(layout?: ChromeConfig["layout"]): ChromePair[] {
  const pairs: ChromePair[] = [];
  const hard = new Set(HARD_NEGATIVES.map(([a, b]) => [a, b].sort().join("|")));
  for (const c of configsFor(layout)) {
    const tag = `${c.layout} ${c.theme}`;
    for (let i = 0; i < CHROME_PHOTOS.length; i++) {
      const a = CHROME_PHOTOS[i]!;
      pairs.push({ category: `+ ${tag} screenshot vs original`, expected: true, viral: chromePath(c, a), candidate: `${ORIGINALS_DIR}${a}.jpg` });
      for (let j = i + 1; j < CHROME_PHOTOS.length; j++) {
        const b = CHROME_PHOTOS[j]!;
        const kind = hard.has([a, b].sort().join("|")) ? "same scene" : "other photo";
        pairs.push({ category: `- identical ${tag} chrome, ${kind}`, expected: false, viral: chromePath(c, a), candidate: chromePath(c, b) });
      }
    }
  }
  return pairs;
}

if (import.meta.url === `file://${process.argv[1]}`) await makeChrome(undefined, true);
