/**
 * Prints one receipt as JSON.
 *
 *   npm run trace -- --mode fixture --scenario recycled-photo --input https://x.com/example_viral/status/1991000000000000001
 *   npm run trace -- --mode fixture --scenario fresh-photo --input ./photo.jpg --caption "Morning fog over the reservoir trail"
 *   npm run trace -- --mode live --input https://x.com/<user>/status/<id> --events
 *
 * --input takes an X or Reddit post link, an image URL, a local image file, or `text:<words>`.
 * Live mode reads DESEARCH_API_KEY, MACROCOSMOS_API_KEY, CHUTES_API_KEY (and ITSAI_API_KEY with --its-ai).
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { httpFetchImage } from "../src/fetchImage.ts";
import { FsRawStore } from "../src/rawStore.ts";
import { createAdapters, fixtureVerifyMatch, matcherVerifyMatch, unavailableVerifyMatch, type MatcherModule } from "../src/setup.ts";
import { traceReceipt, type TraceInput, type VerifyMatch } from "../src/trace.ts";

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };

function fail(message: string): never {
  process.stderr.write(`trace: ${message}\n`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "fixture" },
    input: { type: "string" },
    scenario: { type: "string", default: "recycled-photo" },
    caption: { type: "string" },
    "posted-at": { type: "string" },
    "its-ai": { type: "boolean", default: false },
    matcher: { type: "string" },
    events: { type: "boolean", default: false },
    "raw-dir": { type: "string", default: path.join(import.meta.dirname, "..", ".raw") },
  },
});

const mode = values.mode;
if (mode !== "fixture" && mode !== "live") fail(`--mode must be fixture or live, got ${mode}`);
const raw = values.input ?? fail("--input is required");

async function parseInput(value: string): Promise<TraceInput> {
  const extra = { caption: values.caption, posted_at: values["posted-at"] };
  if (value.startsWith("text:")) return { kind: "text", text: value.slice(5), posted_at: values["posted-at"] };
  if (/^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\//i.test(value)) return { kind: "x_url", url: value };
  if (/^https?:\/\/([a-z]+\.)?reddit\.com\//i.test(value)) return { kind: "reddit_url", url: value };
  if (/^https?:\/\//i.test(value)) return { kind: "image_url", url: value, ...extra };
  if (existsSync(value)) {
    const mime = MIME[path.extname(value).toLowerCase()] ?? fail(`unsupported image type: ${value}`);
    return { kind: "image_upload", bytes: new Uint8Array(await readFile(value)), mime, filename: path.basename(value), ...extra };
  }
  return { kind: "text", text: value, posted_at: values["posted-at"] };
}

async function loadMatcher(): Promise<VerifyMatch> {
  if (values.matcher) {
    const mod = (await import(path.resolve(values.matcher))) as Partial<MatcherModule>;
    if (typeof mod.verifyMatch !== "function") fail(`${values.matcher} does not export verifyMatch`);
    return matcherVerifyMatch(mod as MatcherModule);
  }
  if (mode === "fixture") return fixtureVerifyMatch(values.scenario);
  process.stderr.write("trace: no --matcher given; no candidate can be compared, so no headwater will be named\n");
  return unavailableVerifyMatch;
}

let adapters;
try {
  adapters = createAdapters({ mode, scenario: values.scenario, itsAiEnabled: values["its-ai"] || undefined });
} catch (err) {
  fail((err as Error).message);
}

const receipt = await traceReceipt(await parseInput(raw), {
  adapters,
  verifyMatch: await loadMatcher(),
  rawStore: new FsRawStore({ dir: values["raw-dir"] }),
  fetchImage: mode === "live" ? httpFetchImage : undefined,
  onEvent: values.events ? (e) => process.stderr.write(`${JSON.stringify(e.type === "done" ? { type: "done", at: e.at } : e)}\n`) : undefined,
});
process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
