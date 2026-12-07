import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { goldenSetJsonSchema } from "../src/json-schema.js";
import { CHIPS_PATH, GOLDEN_DIR, GOLDEN_SET_PATH, SCHEMA_PATH, checkChips, inputMonth, linkHandle, loadChips, loadGoldenSet } from "../src/load.js";
import { Chips, COVERED_PLATFORMS, GoldenSet, PLATFORM_EPOCH, waybackStamp, wordCount } from "../src/schema.js";
import { deadlineMs, isScoredPositive, scoreCase, toMs } from "../src/score.js";
import { asLive, fixtureReceipt, withHeadwater } from "./helpers.js";

const set = loadGoldenSet();

/** The private accounts and creators critique/golden-set-verdict.md (blocker 6) says must never be published. */
const PRIVATE_FROM_VERDICT = [
  "private_acct_38", "private_acct_09", "private_acct_27", "private_acct_49", "private_acct_10", "private_acct_41", "private_acct_34",
  "private_acct_23", "private_acct_50", "private_acct_33", "private_acct_37", "private_acct_39", "private_acct_46",
  "private_acct_30", "private_acct_02", "private_acct_11", "private_acct_03", "private_acct_51", "private_acct_07", "private_acct_29", "private_acct_05",
];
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

describe("the known answer scores as right", () => {
  const covered = (COVERED_PLATFORMS as readonly string[]);
  const normalise = (d: string): string => (/^\d{4}-\d{2}$/.test(d) ? `${d}-01T00:00:00Z` : /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00Z` : d);

  it("scores a verified headwater at each scored positive's own covered origin date as hit (or review for an older upper bound)", async () => {
    const live = asLive(await fixtureReceipt());
    const wrong: string[] = [];
    let checked = 0;
    for (const c of set.cases.filter(isScoredPositive)) {
      const origin = c.earliest_on_covered_platforms ?? (covered.includes(c.expected_earliest.platform) ? c.expected_earliest : null);
      if (!origin?.date) continue;
      const posted_at = normalise(origin.date);
      if (toMs(posted_at) >= toMs(c.scoring.input_date)) continue; // not an earlier copy by its own date
      checked++;
      const outcome = scoreCase(c, withHeadwater(live, { posted_at, url: "https://example.com/synthetic.jpg" }), 7).outcome;
      const olderUpperBound = c.scoring.kind === "upper_bound" && toMs(posted_at) < toMs(c.scoring.target_date) && outcome === "review";
      if (outcome !== "hit" && !olderUpperBound) wrong.push(`${c.id}: ${posted_at} scored ${outcome}`);
    }
    expect(checked).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
  });

  it("gives every scored target a date a post could carry on its platform", () => {
    for (const c of set.cases.filter(isScoredPositive)) {
      const { target_platform, target_date } = c.scoring;
      if (target_platform in PLATFORM_EPOCH) {
        expect(target_date.slice(0, 10) >= PLATFORM_EPOCH[target_platform as keyof typeof PLATFORM_EPOCH], c.id).toBe(true);
      }
    }
  });

  it("ties a Wayback target_source_url to target_date", () => {
    expect(waybackStamp("https://web.archive.org/web/20081020135240/https://example.com/a")).toBe("2008-10-20T13:52:40Z");
    expect(waybackStamp("https://example.com/web/20081020135240/")).toBeNull();
    const withSource = (url: string, target_date: string) =>
      GoldenSet.safeParse({
        ...raw,
        cases: raw.cases.map((c, j) =>
          j === 0 ? { ...c, scoring: { ...(c as { scoring: object }).scoring, target_date, target_source_url: url } } : c,
        ),
      });
    const url = "https://web.archive.org/web/20190101120000/https://example.com/a";
    expect(withSource(url, "2019-01-01T12:00:00Z").success).toBe(true);
    expect(withSource(url, "2019-01-01T12:00:01Z").success).toBe(false);
    const kuwait = set.cases.find((c) => c.id === "kuwait-oil-fires-1991-nasa-2026");
    const colorized = set.cases.find((c) => c.id === "colorized-1944-school-prayer-iwm-2026");
    expect(kuwait?.scoring.target_source_url).toContain("/web/20081020135240/");
    expect(colorized?.scoring.target_source_url).toContain("/web/20160304095957/");
  });

  it("rejects a scored target before its platform existed", () => {
    const i = raw.cases.findIndex((c) => (c as { scoring: { kind: string } }).scoring.kind === "exact");
    const edit = (platform: string, date: string, kind = "exact") =>
      GoldenSet.safeParse({
        ...raw,
        cases: raw.cases.map((c, j) => (j === i ? { ...c, scoring: { ...(c as { scoring: object }).scoring, target_platform: platform, target_date: date, kind } } : c)),
      });
    expect(edit("web", "1944-12-31").success).toBe(false);
    expect(edit("web", "1944-12-31", "event_date").success).toBe(false);
    expect(edit("x", "2006-03-20").success).toBe(false);
    expect(edit("reddit", "2005-06-22").success).toBe(false);
    expect(edit("web", "1991-08-06").success).toBe(true);
    expect(edit("facebook", "2004-01-01").success).toBe(true);
  });
});

describe("golden-set.json", () => {
  it("conforms to the schema", () => {
    expect(GoldenSet.safeParse(JSON.parse(readFileSync(GOLDEN_SET_PATH, "utf8"))).success).toBe(true);
  });

  it("allows an input's posted_at only on a negative proxy, equal to its input_date", () => {
    const negIndex = raw.cases.findIndex((c) => c.category === "negative_proxy");
    const posIndex = raw.cases.findIndex((c) => c.category !== "negative_proxy");
    const edited = (i: number, trace_input: Record<string, unknown>) =>
      GoldenSet.safeParse({ ...raw, cases: raw.cases.map((c, j) => (j === i ? { ...c, trace_input } : c)) });
    const neg = raw.cases[negIndex]?.trace_input as Record<string, unknown>;
    expect(edited(negIndex, { ...neg, posted_at: "2026-12-01T00:00:00Z" }).success).toBe(false);
    const image = { kind: "image_url", url: "https://upload.wikimedia.org/a.jpg", posted_at: "2026-12-01T00:00:00Z" };
    expect(edited(posIndex, image).success).toBe(false);
  });

  it("has 12 to 60 positive cases and at least one negative proxy", () => {
    const negatives = set.cases.filter((c) => c.category === "negative_proxy");
    const positives = set.cases.length - negatives.length;
    expect(positives).toBeGreaterThanOrEqual(12);
    expect(positives).toBeLessThanOrEqual(60);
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
    for (const c of set.cases) expect(toMs(c.scoring.target_date), c.id).toBeLessThanOrEqual(toMs(c.scoring.input_date));
  });

  it("keeps every scored case's hit deadline at or before its input, at any tolerance", () => {
    const scored = set.cases.filter(isScoredPositive);
    expect(scored.length).toBeGreaterThanOrEqual(8);
    for (const c of scored) {
      for (const tol of [0, 7, 365]) expect(deadlineMs(c, tol), `${c.id} tol ${tol}`).toBeLessThanOrEqual(toMs(c.scoring.input_date));
    }
  });

  it("records text-input cases instead of scoring them", () => {
    for (const c of set.cases.filter((c) => c.trace_input.kind === "text")) expect(isScoredPositive(c), c.id).toBe(false);
  });

  it("does not score hollywood-sign-grok-2025 against an image it was never tied to", () => {
    const c = set.cases.find((c) => c.id === "hollywood-sign-grok-2025");
    expect(c?.scoring.kind).toBe("origin_unknown");
    expect(c?.category).toBe("ai_presented_as_real");
  });

  it("lists every private account named in the verdict under publication_limits", () => {
    const limited = new Set(set.cases.flatMap((c) => c.publication_limits.map((l) => l.value.toLowerCase())));
    for (const h of PRIVATE_FROM_VERDICT) expect(limited.has(h.toLowerCase()), h).toBe(true);
  });

  it("never stores media files, only links", () => {
    for (const u of allUrls(raw)) expect(u.startsWith("data:"), u).toBe(false);
  });
});

describe("chips.json", () => {
  it("agrees with golden-set.json: link, source, at most one political chip", () => {
    expect(checkChips(chips, set)).toEqual([]);
    for (const chip of chips.chips) expect(wordCount(chip.label)).toBeLessThanOrEqual(3);
  });

  it("gives every chip a display label that hides the link's handle", () => {
    for (const chip of chips.chips) {
      const handle = linkHandle(chip.link);
      if (handle) expect(chip.display_label.toLowerCase(), chip.id).not.toContain(handle.toLowerCase());
      expect(chip.display_label, chip.id).not.toMatch(/[@/]|http/);
    }
    expect(chips.chips.filter((chip) => linkHandle(chip.link) !== null).length).toBeGreaterThanOrEqual(3);
  });

  it("refuses a display label that leaks a handle, a do-not-publish name, a URL or the wrong month", () => {
    const first = chips.chips[0];
    if (!first) throw new Error("no chips");
    const handle = linkHandle(first.link);
    if (!handle) throw new Error("first chip should be an X post");
    const month = inputMonth(set.cases.find((c) => c.id === first.id)?.scoring.input_date ?? "");
    const withLabel = (display_label: string) => checkChips({ ...chips, chips: [{ ...first, display_label }] }, set);
    expect(withLabel(`${handle} post, ${month}`).join("\n")).toMatch(/shows the link's handle/);
    expect(withLabel(`private_acct_05 post, ${month}`).join("\n")).toMatch(/do-not-publish private_acct_05/);
    expect(withLabel("X post, Jan 1999").join("\n")).toMatch(/input's month/);
    expect(() => Chips.parse({ ...chips, chips: [{ ...first, display_label: `x.com/${handle}` }] })).toThrow(/handle, URL or path/);
    expect(withLabel(`X post, ${month}`)).toEqual([]);
  });

  it("reads handles out of X, Twitter and Reddit links only", () => {
    expect(linkHandle("https://twitter.com/someone/status/1")).toBe("someone");
    expect(linkHandle("https://www.reddit.com/user/someone/comments/a")).toBe("someone");
    expect(linkHandle("https://www.reddit.com/r/pics/comments/a")).toBeNull();
    expect(linkHandle("https://upload.wikimedia.org/wikipedia/commons/c/c4/a.jpg")).toBeNull();
  });

  it("carries a negative proxy's upload time with its link, and nothing else does", () => {
    const fresh = chips.chips.find((chip) => chip.id === "negative-commons-taitung-scale-2026");
    expect(fresh?.posted_at).toBe("2026-12-06T23:46:15Z");
    for (const chip of chips.chips.filter((ch) => ch !== fresh)) expect(chip.posted_at, chip.id).toBeUndefined();
    if (!fresh) throw new Error("fresh-photo chip missing");
    const problems = checkChips({ ...chips, chips: [{ ...fresh, posted_at: "2026-12-01T00:00:00Z" }] }, set);
    expect(problems.join("\n")).toMatch(/posted_at must be the case's trace_input.posted_at/);
  });

  it("stays provisional until a recorded live run", () => {
    for (const chip of chips.chips) expect(chip.provisional, chip.id).toBe(true);
  });

  it("includes a genuine photo from an earlier event", () => {
    const recycled = chips.chips.filter((chip) => set.cases.find((c) => c.id === chip.id)?.tags.includes("real_photo"));
    expect(recycled.length).toBeGreaterThanOrEqual(1);
  });
});

describe("public copy", () => {
  const limits = set.cases.flatMap((c) => c.publication_limits.filter((l) => l.kind !== "visual"));
  const publicTexts: [string, string][] = [
    ["golden/README.md", readFileSync(`${GOLDEN_DIR}/README.md`, "utf8")],
    ...loadChips(CHIPS_PATH).chips.map((chip): [string, string] => [`chip ${chip.id}`, `${chip.label}\n${chip.display_label}\n${chip.why}`]),
  ];

  it("never names a do-not-publish account or creator", () => {
    expect(limits.length).toBeGreaterThan(15);
    for (const [where, text] of publicTexts) {
      const lower = text.toLowerCase();
      for (const l of limits) expect(lower.includes(l.value.toLowerCase()), `${where} names ${l.value}`).toBe(false);
    }
  });

  it("never characterises an account", () => {
    for (const [where, text] of publicTexts) expect(text, where).not.toMatch(/\b(spreaders?|bots?|fabricators?)\b/i);
  });
});

describe("schema.json", () => {
  it("matches the zod schema (run `npm run emit-schema` after changing it)", () => {
    const onDisk = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as unknown;
    expect(onDisk).toEqual(goldenSetJsonSchema());
  });
});
