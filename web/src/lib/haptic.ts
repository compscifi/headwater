/**
 * One tick of cause and effect, on Android Chrome only: iOS Safari has no web vibration API, so iPhone users feel
 * nothing and every haptic also has a visible signal. Confirm ticks are throttled to one per 400 ms; the headwater
 * and the limit of survey always play. Chrome ignores it until the page has had a tap; the Trace tap is that tap.
 */
const PATTERNS = {
  confirm: 10,
  headwater: [12, 60, 18],
  limit: 8,
} as const;

export type HapticKind = keyof typeof PATTERNS;

const THROTTLE_MS = 400;
let last = Number.NEGATIVE_INFINITY;

/** The payoffs. They never wait out the throttle: a tick still running is cut short so the payoff is felt. */
const PAYOFF: ReadonlySet<HapticKind> = new Set(["headwater", "limit"]);

export function haptic(kind: HapticKind, now: number = performance.now()): boolean {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return false;
  const payoff = PAYOFF.has(kind);
  if (!payoff && now - last < THROTTLE_MS) return false;
  if (payoff) navigator.vibrate(0);
  last = now;
  return navigator.vibrate(PATTERNS[kind] as VibratePattern);
}
