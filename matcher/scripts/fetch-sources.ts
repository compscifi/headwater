/**
 * Re-creates test-images/originals from Wikimedia Commons: fetches each
 * file's licence metadata and a 1280 px rendition, then stores it at a long
 * side of at most 1024 px as a JPEG under 300 KB. Run: npx tsx scripts/fetch-sources.ts
 */
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { ORIGINALS_DIR, SOURCES } from "./corpus.ts";

const USER_AGENT = "headwater-matcher-test/0.1 (test corpus fetch)";
const MAX_BYTES = 300 * 1024;

interface ImageInfo {
  thumburl?: string;
  url: string;
  descriptionurl: string;
  extmetadata: Record<string, { value: string } | undefined>;
}

async function main(): Promise<void> {
  await mkdir(ORIGINALS_DIR, { recursive: true });
  const api = new URL("https://commons.wikimedia.org/w/api.php");
  api.search = new URLSearchParams({
    action: "query",
    format: "json",
    titles: SOURCES.map((s) => s.title).join("|"),
    prop: "imageinfo",
    iiprop: "url|extmetadata",
    iiextmetadatafilter: "LicenseShortName",
    iiurlwidth: "1280",
  }).toString();
  const res = await fetch(api, { headers: { "user-agent": USER_AGENT } });
  const body = (await res.json()) as { query: { pages: Record<string, { title: string; imageinfo: ImageInfo[] }> } };
  const byTitle = new Map(Object.values(body.query.pages).map((p) => [p.title, p.imageinfo[0]!]));

  for (const source of SOURCES) {
    const info = byTitle.get(source.title);
    if (!info) throw new Error(`Commons has no ${source.title}`);
    const raw = await download(info.thumburl ?? info.url);
    let quality = 82;
    let out: Buffer;
    do {
      out = await sharp(raw).rotate().resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer();
      quality -= 6;
    } while (out.length > MAX_BYTES && quality > 40);
    await writeFile(`${ORIGINALS_DIR}${source.slug}.jpg`, out);
    const meta = await sharp(out).metadata();
    console.log(
      `${source.slug}.jpg  ${meta.width}x${meta.height}  ${(out.length / 1024).toFixed(0)} KB  ` +
        `licence: ${info.extmetadata.LicenseShortName?.value ?? "?"}  ${info.descriptionurl}`,
    );
  }
}

/** Commons throttles bursts with an HTML 429 page, so pace requests and retry. */
async function download(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    await new Promise((r) => setTimeout(r, 1500 * attempt));
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT } });
    if (res.ok && res.headers.get("content-type")?.startsWith("image/")) return Buffer.from(await res.arrayBuffer());
    await res.body?.cancel();
    if (attempt >= 4) throw new Error(`HTTP ${res.status} (${res.headers.get("content-type")}) for ${url}`);
  }
}

await main();
