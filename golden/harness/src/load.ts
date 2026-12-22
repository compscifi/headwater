import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Chips, type GoldenCase, GoldenSet } from "./schema.js";
import { type Split, type Splittable, splitOf } from "./split.js";

export const HARNESS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const GOLDEN_DIR = resolve(HARNESS_DIR, "..");
export const GOLDEN_SET_PATH = resolve(GOLDEN_DIR, "golden-set.json");
export const CHIPS_PATH = resolve(GOLDEN_DIR, "chips.json");
export const SCHEMA_PATH = resolve(GOLDEN_DIR, "schema.json");
export const PREREGISTRATION_PATH = resolve(GOLDEN_DIR, "preregistration.json");
export const RESULTS_DIR = resolve(GOLDEN_DIR, "results");

function parseFile<T extends z.ZodType>(schema: T, path: string): z.infer<T> {
  const result = schema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!result.success) {
    throw new Error(`${path} is invalid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const loadGoldenSet = (path = GOLDEN_SET_PATH): GoldenSet => parseFile(GoldenSet, path);
export const loadChips = (path = CHIPS_PATH): Chips => parseFile(Chips, path);

/** Where a chip's `source` must point: the case's first fact check, or the Commons page for a negative proxy. */
export function chipSource(c: GoldenCase): { outlet: string; url: string | null } {
  const fc = c.factcheck_urls[0];
  if (fc) return { outlet: fc.outlet, url: fc.url };
  return { outlet: "Wikimedia Commons", url: c.expected_earliest.url };
}

export const POLITICAL_TAG = "politics_or_war";

/** "Oct 2024": the month a chip's input was posted (UTC), as its display label shows it. */
export const inputMonth = (isoDate: string): string =>
  new Date(isoDate).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** Accounts of public offices and officials: the only ones the golden set may name. */
const PUBLIC_ACCOUNTS = new Set(["eliothiggins", "israelipm", "jeremycorbyn", "mrsantosny", "realdonaldtrump", "secwar"]);

/**
 * Every account a text names, in a social link, as an @handle or as u/name, apart from `PUBLIC_ACCOUNTS`. People
 * whose posts a fact check cites are private individuals, so the set keeps their posts by ID and never by name:
 * `x.com/i/status/<id>` opens a post without its author's handle.
 */
export function accountsNamed(text: string): string[] {
  const found = [
    ...text.matchAll(/(?:x|twitter)\.com\/(\w+)/gi),
    ...text.matchAll(/reddit\.com\/(?:user|u)\/([\w-]+)/gi),
    ...text.matchAll(/facebook\.com\/(?!photo\b|groups\b)([\w.]+)/gi),
    ...text.matchAll(/threads\.net\/@([\w.]+)/gi),
    // Not followed by a slash: that is an npm scope, like @headwater/core.
    ...text.matchAll(/(?<![\w@/])@(\w[\w.]*)(?![\w./])/g),
    ...text.matchAll(/(?<![\w/])u\/([\w-]+)/g),
  ].map((m) => m[1] ?? "");
  return [...new Set(found.filter((name) => name !== "i" && !PUBLIC_ACCOUNTS.has(name.toLowerCase())))];
}

/** The display labels a chip may use: what it is and its month, nothing else. */
const DISPLAY_LABEL = /^(X post|Reddit post|Wikimedia Commons image), [A-Z][a-z]{2} \d{4}$/;

/**
 * chips.json is the one list the web app reads, so it must agree with golden-set.json:
 * the link is the case's trace input, the source its fact check, and at most one chip is political.
 * A chip is a hand-picked demo, so its case must be in the tuning split. Neither the link nor the display label may name an account.
 */
export function checkChips(chips: Chips, set: GoldenSet, splitter: (c: Splittable) => Split = splitOf): string[] {
  const byId = new Map(set.cases.map((c) => [c.id, c]));
  const problems: string[] = [];
  let political = 0;
  for (const chip of chips.chips) {
    const c = byId.get(chip.id);
    if (!c) {
      problems.push(`${chip.id}: no such case`);
      continue;
    }
    if (splitter(c) === "heldout") problems.push(`${chip.id}: a chip must be a tuning case; held-out cases are never demoed`);
    if (c.trace_input.kind === "text") problems.push(`${chip.id}: a text-input case cannot be a chip`);
    else {
      if (chip.link !== c.trace_input.url) problems.push(`${chip.id}: link is not the case's trace_input.url`);
      const postedAt = c.trace_input.kind === "image_url" ? c.trace_input.posted_at : undefined;
      if (chip.posted_at !== postedAt) problems.push(`${chip.id}: posted_at must be the case's trace_input.posted_at (${postedAt ?? "none"})`);
    }
    const source = chipSource(c);
    if (chip.source.url !== source.url || chip.source.outlet !== source.outlet) {
      problems.push(`${chip.id}: source must be ${source.outlet} ${source.url}`);
    }
    const month = inputMonth(c.scoring.input_date);
    if (!chip.display_label.endsWith(`, ${month}`)) problems.push(`${chip.id}: display_label must end with the input's month, ", ${month}"`);
    if (!DISPLAY_LABEL.test(chip.display_label)) problems.push(`${chip.id}: display_label must be the platform and month only, like "X post, Oct 2024"`);
    for (const name of accountsNamed(chip.link)) problems.push(`${chip.id}: link names the account ${name}; use x.com/i/status/<id>`);
    if (c.tags.includes(POLITICAL_TAG)) political++;
  }
  if (political > 1) problems.push(`${political} chips are tagged ${POLITICAL_TAG}; at most one`);
  if (new Set(chips.chips.map((c) => c.id)).size !== chips.chips.length) problems.push("duplicate chip ids");
  return problems;
}
