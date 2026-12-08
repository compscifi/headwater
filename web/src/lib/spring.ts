/**
 * The spring mark at the headwater, drawn as a survey sheet draws a spring: contour lines run across the box and bend
 * into a V that points upstream where they cross the stream; an open circle sits just below the innermost V and the
 * stream leaves it downward through the others. Never rings: concentric arcs read as a broadcast icon.
 *
 * Seeded from the receipt id, so each receipt's spring is its own and the same receipt always draws the same one.
 */

export const SPRING_BOX = 64;
export const SPRING_X = 32;
export const SPRING_R = 5.5;

/** A small deterministic generator (a string hash feeding a 32-bit mix). */
export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (const ch of seed) {
    h = Math.imul(h ^ ch.charCodeAt(0), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

export type SpringGeometry = {
  /** Circle centre y; x is always {@link SPRING_X}. */
  cy: number;
  /** Contour paths, the innermost (above the spring) first. */
  contours: string[];
  /** The stream: from the circle's bottom edge to the bottom of the box. */
  stream: string;
};

const f = (n: number) => Number(n.toFixed(1)).toString();

/**
 * One contour across the whole box: a gently wandering line that turns into a narrow, sharp V at the stream,
 * pointing upstream (up). Narrow and sharp, as on a survey sheet, so it reads as ground crossed by water and not
 * as a chevron or an arrow.
 */
function contour(r: () => number, apex: number, depth: number, halfWidth: number): string {
  const arms = apex + depth;
  const x0 = SPRING_X - halfWidth;
  const x1 = SPRING_X + halfWidth;
  const drift = () => (r() - 0.5) * 3;
  const left = arms + drift();
  const right = arms + drift();
  const midL = arms + drift() * 0.6;
  const midR = arms + drift() * 0.6;
  return [
    `M0 ${f(left)}`,
    `C${f(x0 * 0.3)} ${f(left)} ${f(x0 * 0.45)} ${f(midL)} ${f(x0 * 0.65)} ${f(midL)}`,
    `S${f(x0 - 2)} ${f(arms)} ${f(x0)} ${f(arms - 0.4)}`,
    `L${f(SPRING_X)} ${f(apex)}`,
    `L${f(x1)} ${f(arms - 0.4)}`,
    `C${f(x1 + 2)} ${f(arms)} ${f(x1 + (SPRING_BOX - x1) * 0.3)} ${f(midR)} ${f(x1 + (SPRING_BOX - x1) * 0.5)} ${f(midR)}`,
    `S${f(SPRING_BOX - 4)} ${f(right)} ${SPRING_BOX} ${f(right)}`,
  ].join(" ");
}

export function springGeometry(seed: string): SpringGeometry {
  const r = seeded(seed);
  const count = r() < 0.5 ? 3 : 4;
  const cy = 20 + r() * 3;

  // The innermost V sits clear above the circle: its arms end above the circle's top edge.
  const innerDepth = 5 + r() * 2;
  const innerApex = cy - SPRING_R - 4 - innerDepth;
  const contours = [contour(r, innerApex, innerDepth, 6 + r() * 2)];

  // The rest cross the stream below the spring, evenly spaced with a little play, and all inside the box.
  const below = count - 1;
  const top = cy + SPRING_R + 9;
  const last = SPRING_BOX - 6;
  for (let k = 0; k < below; k++) {
    const depth = 5 + r() * 2.5;
    const at = below === 1 ? (top + last) / 2 : top + ((last - top) * k) / (below - 1);
    const apex = Math.min(at + (r() - 0.5) * 2, SPRING_BOX - 3 - depth) - depth / 2;
    contours.push(contour(r, apex, depth, 6 + r() * 3 + k));
  }

  return { cy, contours, stream: `M${SPRING_X} ${f(cy + SPRING_R)} L${SPRING_X} ${SPRING_BOX}` };
}
