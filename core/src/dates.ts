import { CONFIRMING_METHODS, type MatchMethod, type Platform } from "./schema.ts";

const DAY_MS = 86_400_000;

export const DEFAULT_WINDOW_STEPS_DAYS = [1, 7, 30, 180, 365] as const;

export interface SearchWindow {
  label: string;
  /** Inclusive, ISO 8601 UTC to the second. */
  start: string;
  /** Inclusive, ISO 8601 UTC to the second. */
  end: string;
}

function iso(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

/**
 * Backward-stepped, non-overlapping windows ending at the reference time.
 * Steps [1, 7, 30] give [ref-1d, ref], [ref-7d, ref-1d-1s], [ref-30d, ref-7d-1s].
 * Both ends are inclusive (Desearch treats start_date and end_date that way), hence the 1 s gap.
 */
export function buildWindows(reference: Date, stepsDays: readonly number[] = DEFAULT_WINDOW_STEPS_DAYS): SearchWindow[] {
  const steps = [...stepsDays];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (!(step > 0) || (i > 0 && step <= steps[i - 1]!)) {
      throw new Error(`window steps must be positive and strictly increasing, got ${steps.join(", ")}`);
    }
  }
  const ref = reference.getTime();
  const windows: SearchWindow[] = [];
  let endMs = ref;
  for (const step of steps) {
    const startMs = ref - step * DAY_MS;
    windows.push({ label: `${step}d`, start: iso(startMs), end: iso(endMs) });
    endMs = startMs - 1000;
  }
  return windows;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// X's legacy format: "Wed Oct 10 20:19:24 +0000 2018".
const LEGACY_X = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4}) (\d{4})$/;

/** Parses ISO 8601 (zone required, or treated as UTC when absent) and X's legacy timestamp. Returns ISO UTC or null. */
export function parseTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value !== "string" || value.trim() === "") return null;
  const s = value.trim();
  const legacy = LEGACY_X.exec(s);
  if (legacy) {
    const [, mon, day, hh, mm, ss, zone, year] = legacy;
    const month = MONTHS.indexOf(mon!.toLowerCase());
    if (month < 0) return null;
    const sign = zone!.startsWith("-") ? -1 : 1;
    const offsetMin = sign * (Number(zone!.slice(1, 3)) * 60 + Number(zone!.slice(3, 5)));
    const ms = Date.UTC(Number(year), month, Number(day), Number(hh), Number(mm), Number(ss)) - offsetMin * 60_000;
    return new Date(ms).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
    let withZone = s;
    if (!hasZone) withZone = s.length === 10 ? `${s}T00:00:00Z` : `${s}Z`;
    const ms = Date.parse(withZone);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

const PLATFORM_RANK: Record<Platform, number> = { x: 0, reddit: 1, web: 2, upload: 3, text: 4 };

export interface Dated {
  posted_at: string;
  platform: Platform | null;
  url: string;
}

/**
 * Total order for copies: earlier first; ties broken by platform (X, Reddit, web), then URL,
 * so the same inputs always pick the same headwater.
 */
export function compareByTime(a: Dated, b: Dated): number {
  const ta = Date.parse(a.posted_at);
  const tb = Date.parse(b.posted_at);
  if (ta !== tb) return ta - tb;
  const pa = a.platform ? PLATFORM_RANK[a.platform] : 9;
  const pb = b.platform ? PLATFORM_RANK[b.platform] : 9;
  if (pa !== pb) return pa - pb;
  return a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
}

/** The earliest copy strictly before the reference time that a confirming method verified, or null. */
export function selectEarliestVerified<T extends Dated & { match: { verified: boolean; method: MatchMethod } }>(
  copies: readonly T[],
  reference: Date,
): T | null {
  const ref = reference.getTime();
  const eligible = copies.filter(
    (c) => c.match.verified && CONFIRMING_METHODS.includes(c.match.method) && Date.parse(c.posted_at) < ref,
  );
  if (eligible.length === 0) return null;
  return [...eligible].sort(compareByTime)[0] ?? null;
}
