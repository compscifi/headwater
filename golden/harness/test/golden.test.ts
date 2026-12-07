import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { goldenSetJsonSchema } from "../src/json-schema.js";
import { GOLDEN_SET_PATH, SCHEMA_PATH, loadChips, loadGoldenSet } from "../src/load.js";
import { COVERED_PLATFORMS, GoldenSet, wordCount } from "../src/schema.js";

const set = loadGoldenSet();
const chips = loadChips();
const raw = JSON.parse(readFileSync(GOLDEN_SET_PATH, "utf8")) as { cases: Record<string, unknown>[] };

/** Every string value under a key ending in "url" or inside a "*_urls" array. */
function allUrls(value: unknown, key = ""): string[] {
  if (typeof value === "string") return /(^|_)urls?$/.test(key) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((v) => allUrls(v, key));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => allUrls(v, k));
  }
  return [];
}

describe("golden-set.json", () => {
  it("conforms to the schema", () => {
    expect(GoldenSet.safeParse(JSON.parse(readFileSync(GOLDEN_SET_PATH, "utf8"))).success).toBe(true);
  });

  it("has 12 to 20 positive cases and at least one negative proxy", () => {
    const negatives = set.cases.filter((c) => c.category === "negative_proxy");
    const positives = set.cases.length - negatives.length;
    expect(positives).toBeGreaterThanOrEqual(12);
    expect(positives).toBeLessThanOrEqual(20);
    expect(negatives.length).toBeGreaterThanOrEqual(1);
  });

  it("uses https for every fact-check URL", () => {
    const urls = set.cases.flatMap((c) => c.factcheck_urls.map((f) => f.url));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(new URL(u).protocol).toBe("https:");
  });

  it("uses https for every URL anywhere in the set", () => {
    const urls = allUrls(raw);
    expect(urls.length).toBeGreaterThan(50);
    for (const u of urls) expect(u.startsWith("https://"), u).toBe(true);
  });

  it("covers every required category, including a Reddit-earliest case", () => {
    const categories = new Set(set.cases.map((c) => c.category));
    for (const cat of ["ai_label_lost", "recycled_old_photo", "caption_drift", "negative_proxy"] as const) {
      expect(categories.has(cat), cat).toBe(true);
    }
    const redditEarliest = set.cases.filter(
      (c) => c.expected_earliest.platform === "reddit" || c.earliest_on_covered_platforms?.platform === "reddit",
    );
    expect(redditEarliest.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps quotes to 25 words and ties each to a listed fact check", () => {
    for (const c of set.cases) {
      const listed = new Set(c.factcheck_urls.map((f) => f.url));
      for (const q of c.verified_by) {
        expect(wordCount(q.quote), `${c.id}: ${q.quote}`).toBeLessThanOrEqual(25);
        expect(listed.has(q.url), `${c.id}: ${q.url}`).toBe(true);
      }
    }
  });

  it("scores positive cases against a platform Headwater searches", () => {
    for (const c of set.cases) {
      if (c.scoring.kind === "origin_unknown" || c.scoring.kind === "nothing_earlier") continue;
      const covered = (COVERED_PLATFORMS as readonly string[]).includes(c.scoring.target_platform);
      expect(covered || c.scoring.kind === "event_date", c.id).toBe(true);
    }
  });

  it("puts the known earliest copy no later than the input", () => {
    for (const c of set.cases) {
      const target = Date.parse(c.scoring.target_date.length === 10 ? `${c.scoring.target_date}T00:00:00Z` : c.scoring.target_date);
      const input = Date.parse(c.scoring.input_date.length === 10 ? `${c.scoring.input_date}T00:00:00Z` : c.scoring.input_date);
      expect(target, c.id).toBeLessThanOrEqual(input);
    }
  });

  it("never stores media files, only links", () => {
    for (const u of allUrls(raw)) expect(u.startsWith("data:"), u).toBe(false);
  });
});

describe("chips.json", () => {
  it("references existing cases with labels of at most 3 words", () => {
    const ids = new Set(set.cases.map((c) => c.id));
    for (const chip of chips.chips) {
      expect(ids.has(chip.id), chip.id).toBe(true);
      expect(wordCount(chip.label)).toBeLessThanOrEqual(3);
    }
    expect(new Set(chips.chips.map((c) => c.id)).size).toBe(chips.chips.length);
  });
});

describe("schema.json", () => {
  it("matches the zod schema (run `npm run emit-schema` after changing it)", () => {
    const onDisk = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as unknown;
    expect(onDisk).toEqual(goldenSetJsonSchema());
  });
});
