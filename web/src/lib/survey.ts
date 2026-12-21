import { seeded } from "./spring";

/**
 * The limit of survey on the honest negative: a band of contour lines, drawn as a survey sheet draws a hill, that
 * stop dead at a hairline. Above the hairline there is nothing, because nothing there was surveyed. The contours are
 * cut at the hairline here, in code, so every point of every path sits on or below it.
 *
 * Seeded from the receipt id, the same way as the spring mark: each receipt's band is its own, and the same receipt
 * always draws the same one.
 */

export const BAND_W = 480;
export const BAND_H = 72;
/** The hairline, in band units from the top. */
export const HAIRLINE_Y = 6;
/** Contours drawn; with the hairline that is the drawing's whole path budget (ten at most). */
export const CONTOURS = 8;

export type SurveyBand = {
  /** One path per contour, innermost first; a contour the hairline cuts is several runs in one path. */
  contours: { d: string; index: boolean }[];
  hairline: { y: number; width: number };
};

const f = (n: number) => Number(n.toFixed(1)).toString();

type Pt = [number, number];

/** The parts of a closed ring that lie on or below the hairline, each run ending exactly on it where it was cut. */
export function cutAtHairline(ring: readonly Pt[], y0: number = HAIRLINE_Y): Pt[][] {
  // A ring wholly below the line is one closed run.
  if (ring.every((p) => p[1] >= y0)) return [[...ring, ring[0]]];
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  const n = ring.length;
  // Start where the ring is above the line, so no run is split across the ring's seam.
  const start = ring.findIndex((p) => p[1] < y0);
  for (let k = 0; k <= n; k++) {
    const p = ring[(start + k) % n];
    const q = ring[(start + k + 1) % n];
    const inside = p[1] >= y0;
    if (inside) run.push(p);
    if (k === n) break;
    if (inside !== q[1] >= y0) {
      const t = (y0 - p[1]) / (q[1] - p[1]);
      const cross: Pt = [p[0] + (q[0] - p[0]) * t, y0];
      if (inside) {
        run.push(cross);
        runs.push(run);
        run = [];
      } else {
        run = [cross];
      }
    }
  }
  if (run.length > 1) runs.push(run);
  return runs.filter((r) => r.length > 1);
}

export function surveyBand(seed: string): SurveyBand {
  const r = seeded(`survey:${seed}`);
  // The hill's top sits low in the band, somewhere across its middle, so the outer contours rise into the hairline.
  const cx = BAND_W * (0.3 + r() * 0.4);
  const cy = BAND_H * 0.85 + r() * 20;
  const phase = r() * Math.PI * 2;
  const lobes = 2 + Math.floor(r() * 2);
  const contours: SurveyBand["contours"] = [];
  for (let k = 1; k <= CONTOURS; k++) {
    const rx = 40 + k * (26 + r() * 8);
    const ry = 10 + k * (10 + r() * 2.5);
    const wobble = 0.05 + r() * 0.04;
    const ring: Pt[] = [];
    for (let a = 0; a < 360; a += 6) {
      const t = (a * Math.PI) / 180;
      const w = 1 + wobble * Math.sin(lobes * t + phase + k * 0.45);
      ring.push([cx + Math.cos(t) * rx * w, cy + Math.sin(t) * ry * w]);
    }
    const runs = cutAtHairline(ring);
    if (runs.length === 0) continue;
    const d = runs.map((run) => `M${run.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}`).join("");
    contours.push({ d, index: k % 5 === 0 });
  }
  return { contours, hairline: { y: HAIRLINE_Y, width: BAND_W } };
}
