import { describe, expect, it } from "vitest";
import { buildWindows, compareByTime, parseTimestamp, selectEarliestVerified } from "../src/dates.ts";
import { keywordQueries } from "../src/keywords.ts";
import { normalizeForQuote, quoteAppearsIn } from "../src/quoteCheck.ts";
import type { MatchMethod } from "../src/schema.ts";

describe("quote check", () => {
  const source = "Made this composite for my storm‑surge art series.\nDigital art, “not a real photo.”  It’s mine.";

  it("accepts real spans, across line breaks, curly quotes and repeated spaces", () => {
    expect(quoteAppearsIn("Digital art, \"not a real photo.\"", source)).toBe(true);
    expect(quoteAppearsIn("art series. Digital art", source)).toBe(true);
    expect(quoteAppearsIn("It's mine.", source)).toBe(true);
    expect(quoteAppearsIn("  Made   this composite ", source)).toBe(true);
  });

  it("accepts the same text in decomposed Unicode (NFC)", () => {
    expect(quoteAppearsIn("Café photo", "the Café photo was old")).toBe(true);
  });

  it("rejects invented, paraphrased or case-changed quotes", () => {
    expect(quoteAppearsIn("This photo is completely real", source)).toBe(false);
    expect(quoteAppearsIn("Digital art, not a real picture.", source)).toBe(false);
    expect(quoteAppearsIn("digital art", source)).toBe(false);
    // A plain hyphen does not match the source's non-breaking hyphen: no dash folding.
    expect(quoteAppearsIn("storm-surge", source)).toBe(false);
  });

  it("rejects quotes too short to prove anything", () => {
    expect(quoteAppearsIn("art", source)).toBe(false);
    expect(quoteAppearsIn("   ", source)).toBe(false);
  });

  it("documents its normalization", () => {
    expect(normalizeForQuote("‘a’ “b”\t\n c")).toBe("'a' \"b\" c");
  });
});

describe("date windows", () => {
  const ref = new Date("2026-11-20T14:05:00Z");

  it("steps backward without overlap, both ends inclusive to the second", () => {
    const w = buildWindows(ref, [1, 7, 30]);
    expect(w).toEqual([
      { label: "1d", start: "2026-11-19T14:05:00Z", end: "2026-11-20T14:05:00Z" },
      { label: "7d", start: "2026-11-13T14:05:00Z", end: "2026-11-19T14:04:59Z" },
      { label: "30d", start: "2026-10-21T14:05:00Z", end: "2026-11-13T14:04:59Z" },
    ]);
  });

  it("uses the default 1, 7, 30, 180, 365 day steps", () => {
    expect(buildWindows(ref).map((w) => w.label)).toEqual(["1d", "7d", "30d", "180d", "365d"]);
  });

  it("rejects steps that are not strictly increasing", () => {
    expect(() => buildWindows(ref, [7, 7])).toThrow();
    expect(() => buildWindows(ref, [0, 1])).toThrow();
  });

  it("parses ISO with offsets, date-only, zone-less (as UTC) and X's legacy format", () => {
    expect(parseTimestamp("2026-11-20T09:00:00+02:00")).toBe("2026-11-20T07:00:00.000Z");
    expect(parseTimestamp("2026-11-20")).toBe("2026-11-20T00:00:00.000Z");
    expect(parseTimestamp("2026-11-20T09:00:00")).toBe("2026-11-20T09:00:00.000Z");
    expect(parseTimestamp("Wed Oct 10 20:19:24 +0000 2018")).toBe("2018-10-10T20:19:24.000Z");
    expect(parseTimestamp("Wed Oct 10 20:19:24 -0130 2018")).toBe("2018-10-10T21:49:24.000Z");
    expect(parseTimestamp("yesterday")).toBeNull();
    expect(parseTimestamp(null)).toBeNull();
  });
});

describe("earliest verified copy", () => {
  const ref = new Date("2026-11-20T14:05:00Z");
  const copy = (
    url: string,
    posted_at: string,
    verified: boolean,
    platform: "x" | "reddit" = "x",
    method: MatchMethod = verified ? "orb_ransac" : "none",
  ) => ({ url, posted_at, platform, match: { verified, method } });

  it("picks the earliest verified copy and ignores unverified ones, however early", () => {
    const copies = [
      copy("https://x.com/b", "2026-03-01T00:00:00Z", true),
      copy("https://x.com/a", "2025-01-01T00:00:00Z", false),
      copy("https://x.com/c", "2026-02-01T00:00:00Z", true),
    ];
    expect(selectEarliestVerified(copies, ref)?.url).toBe("https://x.com/c");
  });

  it("ignores copies at or after the reference time", () => {
    expect(selectEarliestVerified([copy("https://x.com/a", "2026-11-20T14:05:00Z", true)], ref)).toBeNull();
  });

  it("breaks exact ties by platform, then URL, whatever the input order", () => {
    const t = "2026-01-01T00:00:00Z";
    const a = copy("https://www.reddit.com/r/x/1", t, true, "reddit");
    const b = copy("https://x.com/zzz", t, true, "x");
    const c = copy("https://x.com/aaa", t, true, "x");
    for (const order of [[a, b, c], [c, b, a], [b, a, c]]) {
      expect(selectEarliestVerified(order, ref)?.url).toBe("https://x.com/aaa");
    }
    expect([a, b, c].sort(compareByTime).map((x) => x.url)).toEqual(["https://x.com/aaa", "https://x.com/zzz", "https://www.reddit.com/r/x/1"]);
  });

  it("returns null when nothing is verified", () => {
    expect(selectEarliestVerified([copy("https://x.com/a", "2026-01-01T00:00:00Z", false)], ref)).toBeNull();
  });

  it("accepts only confirming methods, whatever the verified flag says", () => {
    const early = copy("https://x.com/a", "2025-01-01T00:00:00Z", true, "x", "not_compared");
    const late = copy("https://x.com/b", "2026-01-01T00:00:00Z", true, "x", "perceptual_hash");
    expect(selectEarliestVerified([early, late], ref)?.url).toBe("https://x.com/b");
    expect(selectEarliestVerified([copy("https://x.com/c", "2025-01-01T00:00:00Z", true, "x", "none")], ref)).toBeNull();
  });
});

describe("caption keyword fallback", () => {
  it("builds 2 to 3 term queries from distinctive caption words, deterministically", () => {
    const q = keywordQueries("BREAKING: a shark is swimming down the flooded highway right now. Stay off the roads tonight. https://t.co/x @someone");
    expect(q).toEqual([
      ["swimming", "flooded", "highway"],
      ["tonight", "shark", "roads"],
      ["down", "stay", "off"],
    ]);
    for (const terms of q) expect(terms.length).toBeGreaterThanOrEqual(2);
  });

  it("returns nothing for a caption with fewer than two usable words", () => {
    expect(keywordQueries("wow!!")).toEqual([]);
  });
});
