import { describe, expect, it } from "vitest";

import { BAND_H, cutAtHairline, HAIRLINE_Y, surveyBand } from "./survey";

/** Every point of a path's runs, from its M and L commands. */
const points = (d: string) =>
  d
    .split(/[ML]/)
    .filter(Boolean)
    .map((pair) => pair.trim().split(" ").map(Number) as [number, number]);

describe("the limit of survey's contour band", () => {
  it("is the same for the same receipt and different for another", () => {
    expect(surveyBand("hw_r_abc")).toEqual(surveyBand("hw_r_abc"));
    expect(surveyBand("hw_r_abc").contours.map((c) => c.d)).not.toEqual(surveyBand("hw_r_xyz").contours.map((c) => c.d));
  });

  it("draws ten paths at most, with the hairline", () => {
    for (const seed of ["a", "demo-fresh", "hw_r_0123456789", "zz"]) {
      const band = surveyBand(seed);
      expect(band.contours.length + 1).toBeLessThanOrEqual(10);
      expect(band.contours.length).toBeGreaterThan(3);
      expect(band.contours.filter((c) => c.index)).toHaveLength(1);
    }
  });

  it("never draws above the hairline: each contour stops dead on it", () => {
    for (const seed of ["a", "demo-fresh", "hw_r_0123456789", "zz", "receipt-7"]) {
      const band = surveyBand(seed);
      expect(band.hairline.y).toBe(HAIRLINE_Y);
      const all = band.contours.flatMap((c) => points(c.d));
      expect(all.every(([, y]) => y >= HAIRLINE_Y)).toBe(true);
      // Some contours reach the hairline and are cut there, so the band reads as stopped, not faded.
      expect(all.filter(([, y]) => y === HAIRLINE_Y).length).toBeGreaterThan(2);
      // And some of the drawing is inside the 72 px band.
      expect(all.some(([, y]) => y < BAND_H)).toBe(true);
    }
  });
});

describe("cutAtHairline", () => {
  it("cuts a ring into the runs below the line, ending exactly on it", () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    expect(cutAtHairline(square, 5)).toEqual([
      [
        [10, 5],
        [10, 10],
        [0, 10],
        [0, 5],
      ],
    ]);
  });

  it("keeps a ring wholly below the line whole and closed, and drops one wholly above", () => {
    const low: [number, number][] = [
      [0, 8],
      [4, 9],
      [2, 12],
    ];
    expect(cutAtHairline(low, 6)).toEqual([[...low, low[0]]]);
    expect(cutAtHairline([[0, 1], [4, 2], [2, 3]], 6)).toEqual([]);
  });
});
