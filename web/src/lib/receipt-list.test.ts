import { describe, expect, it } from "vitest";

import { formatGap, formatWhen, matchLine } from "./receipt-list";

describe("formatWhen", () => {
  it("prints UTC the same everywhere", () => {
    expect(formatWhen("2026-02-02T18:20:00.000Z")).toBe("2 Feb 2026, 18:20 UTC");
    expect(formatWhen(null)).toBeNull();
    expect(formatWhen("not a date")).toBeNull();
  });
});

describe("formatGap", () => {
  it("picks a plain unit", () => {
    expect(formatGap(30 * 60_000)).toBe("30 minutes");
    expect(formatGap(5 * 3_600_000)).toBe("5 hours");
    expect(formatGap(10 * 86_400_000)).toBe("10 days");
    expect(formatGap(25_127_100_000)).toBe("10 months");
    expect(formatGap(3 * 365.25 * 86_400_000)).toBe("3 years");
    expect(formatGap(null)).toBeNull();
    expect(formatGap(-5)).toBeNull();
  });
});

describe("matchLine", () => {
  const base = { phash_distance: 4, dhash_distance: 5, inliers: 800, inlier_ratio: 0.81, verified: true, reason: "r" };
  it("says what confirmed a copy and what rejected one", () => {
    expect(matchLine({ ...base, method: "perceptual_hash" })).toMatchObject({ confirmed: true, text: expect.stringContaining("pHash 4/64") });
    expect(matchLine({ ...base, method: "orb_ransac" })).toMatchObject({ confirmed: true, text: expect.stringContaining("800 RANSAC inliers") });
    expect(matchLine({ ...base, method: "none", verified: false, inliers: 4 })).toMatchObject({ confirmed: false, text: expect.stringMatching(/^Not the same image/) });
    expect(matchLine({ ...base, method: "not_compared", verified: false, reason: "Not compared: timeout" })).toEqual({ confirmed: false, text: "Not compared: timeout" });
  });
});
