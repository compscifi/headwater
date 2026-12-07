import { describe, expect, it } from "vitest";

import { hasLiveKeys, planTrace, SAMPLE_ONLY_REASON } from "./plan";

const KEYS = { DESEARCH_API_KEY: "a", MACROCOSMOS_API_KEY: "b", CHUTES_API_KEY: "c" };
const link = { kind: "link", linkKind: "x_post", url: "https://x.com/example/status/1" } as const;
const upload = { kind: "upload", bytes: new Uint8Array([0xff, 0xd8, 0xff]), mime: "image/jpeg", name: "a.jpg" } as const;

describe("hasLiveKeys", () => {
  it("needs all three required keys, ignoring blanks", () => {
    expect(hasLiveKeys({})).toBe(false);
    expect(hasLiveKeys({ ...KEYS, CHUTES_API_KEY: "  " })).toBe(false);
    expect(hasLiveKeys(KEYS)).toBe(true);
  });
});

describe("planTrace without keys (sample deployment)", () => {
  it("replays a sample example", async () => {
    const plan = planTrace({ kind: "chip", id: "demo-eiffel" }, {});
    expect(plan).toMatchObject({ kind: "run", source: "sample", scenario: "demo-eiffel" });
    if (plan.kind === "run") expect(await plan.input()).toEqual({ kind: "x_url", url: "https://x.com/example_viral/status/1991000000000000001" });
  });

  it("builds the fresh-photo example from the bundled image", async () => {
    const plan = planTrace({ kind: "chip", id: "demo-fresh" }, {});
    if (plan.kind !== "run") throw new Error("expected run");
    const input = await plan.input();
    expect(input).toMatchObject({ kind: "image_upload", mime: "image/jpeg" });
    expect(input.kind === "image_upload" && input.bytes.byteLength).toBeGreaterThan(50_000);
  });

  it("does not fake a real post, a pasted link or an upload on sample data", () => {
    expect(planTrace({ kind: "chip", id: "pope-puffer-2023" }, {})).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("live subnet keys") });
    expect(planTrace(link, {})).toEqual({ kind: "unavailable", reason: SAMPLE_ONLY_REASON });
    expect(planTrace(upload, {})).toEqual({ kind: "unavailable", reason: SAMPLE_ONLY_REASON });
    expect(planTrace({ kind: "chip", id: "missing" }, {}).kind).toBe("unavailable");
  });
});

describe("planTrace with keys (live)", () => {
  it("sends a pasted link and an upload to live mode, and runs a real-post example from its stored link", async () => {
    const pasted = planTrace(link, KEYS);
    expect(pasted).toMatchObject({ kind: "run", source: "live" });
    if (pasted.kind === "run") expect(await pasted.input()).toEqual({ kind: "x_url", url: link.url });

    const uploaded = planTrace(upload, KEYS);
    if (uploaded.kind === "run") expect(await uploaded.input()).toMatchObject({ kind: "image_upload", filename: "a.jpg" });

    const castle = planTrace({ kind: "chip", id: "edinburgh-castle-argentine-flags-2026" }, KEYS);
    if (castle.kind !== "run") throw new Error("expected run");
    expect(castle.source).toBe("live");
    expect(await castle.input()).toEqual({ kind: "x_url", url: "https://x.com/private_acct_48/status/2076987271866171594" });

    const commons = planTrace({ kind: "chip", id: "negative-commons-taitung-scale-2026" }, KEYS);
    if (commons.kind === "run") expect(await commons.input()).toMatchObject({ kind: "image_url" });
  });

  it("keeps the sample examples as samples even when keys are set", () => {
    expect(planTrace({ kind: "chip", id: "demo-eiffel" }, KEYS)).toMatchObject({ source: "sample" });
  });
});
