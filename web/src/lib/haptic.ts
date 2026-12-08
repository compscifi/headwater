/**
 * One tick of cause and effect, on Android Chrome only: iOS Safari has no web vibration API, so iPhone users feel
 * nothing and every haptic also has a visible signal. Throttled to one per 400 ms. Chrome ignores it until the page
 * has had a tap; the Trace tap is that tap.
 */
const PATTERNS = {
  confirm: 10,
  headwater: [12, 60, 18],
  limit: 8,
} as const;

export type HapticKind = keyof typeof PATTERNS;

const THROTTLE_MS = 400;
let last = Number.NEGATIVE_INFINITY;

export function haptic(kind: HapticKind, now: number = performance.now()): boolean {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return false;
  if (now - last < THROTTLE_MS) return false;
  last = now;
  return navigator.vibrate(PATTERNS[kind] as VibratePattern);
}
