import { afterEach, describe, expect, it, vi } from "vitest";

import { haptic } from "./haptic";

describe("haptic", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("throttles confirm ticks to one per 400 ms, but the headwater always plays", () => {
    const vibrate = vi.fn(() => true);
    vi.stubGlobal("navigator", { vibrate });
    expect(haptic("confirm", 10_000)).toBe(true);
    expect(haptic("confirm", 10_200)).toBe(false);
    // The demo's done arrives about 90 ms after its last confirmation.
    expect(haptic("headwater", 10_290)).toBe(true);
    expect(vibrate.mock.calls).toEqual([[10], [0], [[12, 60, 18]]]);
  });

  it("does nothing where the browser has no vibration (iOS Safari)", () => {
    vi.stubGlobal("navigator", {});
    expect(haptic("headwater", 20_000)).toBe(false);
  });
});
