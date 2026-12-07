const Z_95 = 1.959964;

export interface Proportion {
  /** Successes. */
  k: number;
  /** Trials. */
  n: number;
  /** k / n, rounded to 3 places; null when n is 0. */
  rate: number | null;
  /** Wilson 95% interval, rounded to 3 places; null when n is 0. */
  ci_low: number | null;
  ci_high: number | null;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Wilson score interval for k successes in n trials at 95%. Defined for small n and for k = 0 or k = n. */
export function wilson(k: number, n: number): Proportion {
  if (n <= 0) return { k, n, rate: null, ci_low: null, ci_high: null };
  const p = k / n;
  const z2 = Z_95 * Z_95;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, rate: round3(p), ci_low: round3(Math.max(0, centre - half)), ci_high: round3(Math.min(1, centre + half)) };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** "8/10 = 80.0% (95% CI 49.0% to 94.3%)", or "0/0 = not defined" . Never a percentage without n and its interval. */
export function formatProportion(p: Proportion): string {
  if (p.rate === null || p.ci_low === null || p.ci_high === null) return `${p.k}/${p.n} = not defined (n = 0)`;
  return `${p.k}/${p.n} = ${pct(p.rate)} (95% CI ${pct(p.ci_low)} to ${pct(p.ci_high)})`;
}
