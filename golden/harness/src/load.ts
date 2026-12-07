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

/** The account a post link names (X/Twitter handle, Reddit user), or null. */
export function linkHandle(link: string): string | null {
  const url = new URL(link);
  const [first, second] = url.pathname.split("/").filter(Boolean);
  const host = url.hostname.toLowerCase().replace(/^(www|mobile|old)\./, "");
  if ((host === "x.com" || host === "twitter.com") && first) return first;
  if (host === "reddit.com" && (first === "user" || first === "u") && second) return second;
  return null;
}

/**
 * chips.json is the one list the web app reads, so it must agree with golden-set.json:
 * the link is the case's trace input, the source its fact check, and at most one chip is political.
 * A chip is a hand-picked demo, so its case must be in the tuning split. The display label must not leak the link's handle or any do-not-publish name.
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
    const shown = chip.display_label.toLowerCase();
    const handle = linkHandle(chip.link);
    if (handle && shown.includes(handle.toLowerCase())) problems.push(`${chip.id}: display_label shows the link's handle`);
    for (const limit of set.cases.flatMap((gc) => gc.publication_limits)) {
      if (limit.kind !== "visual" && shown.includes(limit.value.toLowerCase())) {
        problems.push(`${chip.id}: display_label names do-not-publish ${limit.value}`);
      }
    }
    if (c.tags.includes(POLITICAL_TAG)) political++;
  }
  if (political > 1) problems.push(`${political} chips are tagged ${POLITICAL_TAG}; at most one`);
  if (new Set(chips.chips.map((c) => c.id)).size !== chips.chips.length) problems.push("duplicate chip ids");
  return problems;
}
