import { describe, expect, it } from "vitest";

import golden from "../../../golden/chips.json";
import { buildChips, chipById, type ServerChip } from "@/data/chips";
import { hasLiveKeys, planTrace, SAMPLE_ONLY_REASON } from "./plan";

const KEYS = { DESEARCH_API_KEY: "a", MACROCOSMOS_API_KEY: "b", CHUTES_API_KEY: "c" };
const link = { kind: "link", linkKind: "x_post", url: "https://x.com/example/status/1" } as const;
const upload = { kind: "upload", bytes: new Uint8Array([0xff, 0xd8, 0xff]), mime: "image/jpeg", name: "a.jpg" } as const;

function confirmed(): ServerChip[] {
  return buildChips([], {
    chips: [
      { id: "c1", label: "C1", display_label: "X post, Mar 2023", link: "https://x.com/someone/status/1", provisional: false },
      { id: "c2", label: "C2", display_label: "Photo, Dec 2026", link: "https://example.com/a.jpg", provisional: false, posted_at: "2026-12-06T23:46:15Z" },
    ],
  });
}

function lookupIn(chips: ServerChip[]) {
  return (id: string) => chips.find((c) => c.id === id);
}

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
    expect(planTrace({ kind: "chip", id: golden.chips[0].id }, {})).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("live subnet keys") });
    expect(planTrace(link, {})).toEqual({ kind: "unavailable", reason: SAMPLE_ONLY_REASON });
    expect(planTrace(upload, {})).toEqual({ kind: "unavailable", reason: SAMPLE_ONLY_REASON });
    expect(planTrace({ kind: "chip", id: "missing" }, {}).kind).toBe("unavailable");
  });
});

describe("planTrace with keys (live)", () => {
  it("sends a pasted link and an upload to live mode", async () => {
    const pasted = planTrace(link, KEYS);
    expect(pasted).toMatchObject({ kind: "run", source: "live" });
    if (pasted.kind === "run") expect(await pasted.input()).toEqual({ kind: "x_url", url: link.url });

    const uploaded = planTrace(upload, KEYS);
    if (uploaded.kind === "run") expect(await uploaded.input()).toMatchObject({ kind: "image_upload", filename: "a.jpg" });
  });

  it("does not run a provisional chip even with keys", () => {
    const provisional = golden.chips.find((g) => g.provisional);
    if (!provisional) throw new Error("golden/chips.json has no provisional chip to test with");
    expect(planTrace({ kind: "chip", id: provisional.id }, KEYS)).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("live run") });
    expect(planTrace({ kind: "chip", id: provisional.id }, {})).toMatchObject({ kind: "unavailable" });
  });

  it("runs a confirmed chip from its stored link, showing the chip's label in place of it", async () => {
    const [post, photo] = confirmed();
    const plan = planTrace({ kind: "chip", id: post.id }, KEYS, lookupIn([post, photo]));
    if (plan.kind !== "run") throw new Error("expected run");
    expect(plan).toMatchObject({ source: "live", inputLabel: post.note });
    expect(await plan.input()).toEqual({ kind: "x_url", url: post.source === "live" ? post.link : "" });
  });

  it("passes the upload time of a photo to core, so a later mirror is not the earliest copy", async () => {
    const withTime = golden.chips.find((g) => "posted_at" in g) as (typeof golden.chips)[number] & { posted_at: string };
    expect(chipById(withTime.id)).toBeDefined();
    const chip = { ...chipById(withTime.id)!, provisional: false } as ServerChip;
    const plan = planTrace({ kind: "chip", id: chip.id }, KEYS, lookupIn([chip]));
    if (plan.kind !== "run") throw new Error("expected run");
    expect(await plan.input()).toEqual({ kind: "image_url", url: chip.source === "live" ? chip.link : "", posted_at: withTime.posted_at });
  });

  it("keeps the sample examples as samples even when keys are set", () => {
    expect(planTrace({ kind: "chip", id: "demo-eiffel" }, KEYS)).toMatchObject({ source: "sample" });
  });
});
