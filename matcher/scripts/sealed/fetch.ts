/**
 * Downloads the sealed held-out corpus into test-images/sealed/: a 1280 px
 * rendition of each photo, and single frames cut with ffmpeg from each
 * video's 1080p (else 720p) transcode. Refuses any file whose Commons licence is not
 * public domain or CC0. Needs ffmpeg on PATH. Run: npm run sealed:fetch
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { SEALED_DIR, SEALED_PHOTOS, SEALED_VIDEOS } from "./corpus.ts";

const USER_AGENT = "headwater-matcher-test/0.1 (held-out corpus fetch)";
const run = promisify(execFile);

interface Info {
  thumburl?: string;
  url: string;
  descriptionurl: string;
  extmetadata: Record<string, { value: string } | undefined>;
  derivatives?: { transcodekey?: string; src: string }[];
}

async function query(titles: string[], prop: "imageinfo" | "videoinfo"): Promise<Map<string, Info>> {
  const api = new URL("https://commons.wikimedia.org/w/api.php");
  const p = prop === "imageinfo" ? "ii" : "vi";
  api.search = new URLSearchParams({
    action: "query",
    format: "json",
    titles: titles.join("|"),
    prop,
    [`${p}prop`]: prop === "imageinfo" ? "url|extmetadata" : "url|extmetadata|derivatives",
    [`${p}extmetadatafilter`]: "LicenseShortName",
    [`${p}urlwidth`]: "1280",
  }).toString();
  const res = await fetch(api, { headers: { "user-agent": USER_AGENT } });
  const body = (await res.json()) as {
    query: { normalized?: { from: string; to: string }[]; pages: Record<string, { title: string } & Record<string, Info[] | undefined>> };
  };
  const out = new Map<string, Info>();
  for (const page of Object.values(body.query.pages)) {
    const info = page[prop]?.[0];
    if (info) out.set(page.title, info);
  }
  for (const n of body.query.normalized ?? []) {
    const info = out.get(n.to);
    if (info) out.set(n.from, info);
  }
  return out;
}

function licence(info: Info, title: string): string {
  const lic = info.extmetadata.LicenseShortName?.value ?? "";
  if (!/public domain|^cc0|^pd/i.test(lic)) throw new Error(`${title}: licence "${lic}" is not public domain or CC0`);
  return lic;
}

async function download(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    await new Promise((r) => setTimeout(r, 1500 * attempt));
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT } });
    if (res.ok && res.headers.get("content-type")?.startsWith("image/")) return Buffer.from(await res.arrayBuffer());
    await res.body?.cancel();
    if (attempt >= 4) throw new Error(`HTTP ${res.status} for ${url}`);
  }
}

async function main(): Promise<void> {
  await mkdir(SEALED_DIR, { recursive: true });
  const photos = await query(SEALED_PHOTOS.map((s) => s.title), "imageinfo");
  for (const s of SEALED_PHOTOS) {
    const info = photos.get(s.title);
    if (!info) throw new Error(`Commons has no ${s.title}`);
    const lic = licence(info, s.title);
    const raw = await download(info.thumburl ?? info.url);
    const out = await sharp(raw).rotate().resize(1280, 1280, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    await writeFile(`${SEALED_DIR}${s.slug}.jpg`, out);
    console.log(`${s.slug}.jpg  ${lic}  ${info.descriptionurl}`);
  }
  const videos = await query(SEALED_VIDEOS.map((v) => v.title), "videoinfo");
  for (const v of SEALED_VIDEOS) {
    const info = videos.get(v.title);
    if (!info) throw new Error(`Commons has no ${v.title}`);
    const lic = licence(info, v.title);
    const derivative = (key: string) => info.derivatives?.find((d) => d.transcodekey === key)?.src;
    const src = derivative("1080p.vp9.webm") ?? derivative("720p.vp9.webm") ?? info.url.split("?")[0]!;
    // Seeking inside a network stream fails on some ffmpeg builds (9.1 exits 69
    // on the VP9 seek), so the transcode is downloaded once and cut locally.
    const dir = await mkdtemp(join(tmpdir(), "sealed-"));
    try {
      const video = join(dir, "video.webm");
      const res = await fetch(src, { headers: { "user-agent": USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${src}`);
      await writeFile(video, Buffer.from(await res.arrayBuffer()));
      for (const t of v.times) {
        const { stdout } = await run(
          "ffmpeg",
          ["-v", "error", "-ss", String(t), "-i", video, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
          { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
        );
        await writeFile(`${SEALED_DIR}${v.slug}-${t}.jpg`, await sharp(stdout).jpeg({ quality: 92 }).toBuffer());
        console.log(`${v.slug}-${t}.jpg  ${lic}  ${info.descriptionurl} at ${t} s`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

await main();
