import { describe, expect, it, vi } from "vitest";

import golden from "../../../golden/chips.json";
import { buildChips, type ServerChip } from "@/data/chips";
import { hasLiveKeys, NEEDS_LIVE_REASON, OFFLINE_LINK_REASON, OFFLINE_PICTURE_REASON, planTrace, type ExampleFinder, type TracePlan } from "./plan";

const KEYS = { DESEARCH_API_KEY: "a", MACROCOSMOS_API_KEY: "b", CHUTES_API_KEY: "c" };
const EIFFEL_POST = "https://x.com/example_viral/status/1991000000000000001";
const link = { kind: "link", linkKind: "x_post", url: "https://x.com/example/status/1" } as const;
const upload = { kind: "upload", bytes: new Uint8Array([0xff, 0xd8, 0xff]), mime: "image/jpeg", name: "a.jpg" } as const;

function confirmed(): ServerChip[] {
  return buildChips([], {
    chips: [
      { id: "c1", label: "C1", display_label: "X post, Mar 2023", link: "https://x.com/someone/status/1", provisional: false },
      { id: "c2", label: "C2", display_label: "Photo, Dec 2026", link: "https://example.com/a.jpg", provisional: false, posted_at: "2026-12-06T23:46:15Z" },
      { id: "c3", label: "C3", display_label: "X post, Apr 2023", link: "https://x.com/other/status/3", provisional: true },
    ],
  });
}

function lookupIn(chips: ServerChip[]) {
  return (id: string) => chips.find((c) => c.id === id);
}

function run(plan: TracePlan) {
  if (plan.kind !== "run") throw new Error(`expected a run, got ${plan.reason}`);
  return plan;
}

const finds = (example: Awaited<ReturnType<ExampleFinder>>): ExampleFinder => vi.fn(async () => example);

describe("hasLiveKeys", () => {
  it("needs all three required keys, ignoring blanks", () => {
    expect(hasLiveKeys({})).toBe(false);
    expect(hasLiveKeys({ ...KEYS, CHUTES_API_KEY: "  " })).toBe(false);
    expect(hasLiveKeys(KEYS)).toBe(true);
  });
});

describe("planTrace offline (no keys)", () => {
  it("runs an offline example", async () => {
    const plan = run(await planTrace({ kind: "chip", id: "demo-eiffel" }, {}));
    expect(plan).toMatchObject({ source: "sample", scenario: "demo-eiffel" });
    expect(await plan.input()).toEqual({ kind: "x_url", url: EIFFEL_POST });
  });

  it("builds the fresh-photo example from the bundled image", async () => {
    const input = await run(await planTrace({ kind: "chip", id: "demo-fresh" }, {})).input();
    expect(input).toMatchObject({ kind: "image_upload", mime: "image/jpeg" });
    expect(input.kind === "image_upload" && input.bytes.byteLength).toBeGreaterThan(50_000);
  });

  it("refuses a real-post example calmly, and an unknown one as not found", async () => {
    expect(await planTrace({ kind: "chip", id: golden.chips[0].id }, {})).toEqual({ kind: "refused", code: "offline", reason: NEEDS_LIVE_REASON });
    expect(await planTrace({ kind: "chip", id: "missing" }, {})).toMatchObject({ kind: "refused", code: "not_found" });
  });

  it("runs the Eiffel example when its post is pasted, and refuses any other link without fetching it", async () => {
    for (const url of [EIFFEL_POST, "https://x.com/i/status/1991000000000000001", "https://x.com/someone_else/status/1991000000000000001"]) {
      const plan = run(await planTrace({ kind: "link", linkKind: "x_post", url }, {}));
      expect(plan).toMatchObject({ source: "sample", scenario: "demo-eiffel" });
      expect(await plan.input()).toEqual({ kind: "x_url", url: EIFFEL_POST });
    }
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      expect(await planTrace(link, {})).toEqual({ kind: "refused", code: "offline", reason: OFFLINE_LINK_REASON });
      expect(await planTrace({ kind: "link", linkKind: "image_url", url: "https://example.com/1991000000000000001.jpg" }, {})).toMatchObject({ code: "offline" });
      expect(await planTrace({ kind: "link", linkKind: "reddit_post", url: "https://www.reddit.com/comments/abc/" }, {})).toMatchObject({ code: "offline" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("runs the Eiffel example's own post when an upload is its picture", async () => {
    const findExample = finds("demo-eiffel");
    const plan = run(await planTrace(upload, {}, { findExample }));
    expect(findExample).toHaveBeenCalledWith(upload.bytes, undefined);
    expect(plan).toMatchObject({ source: "sample", scenario: "demo-eiffel" });
    expect(await plan.input()).toEqual({ kind: "x_url", url: EIFFEL_POST });
  });

  it("traces the reader's own bytes as the fresh photo, with no caption or date of ours", async () => {
    const plan = run(await planTrace(upload, {}, { findExample: finds("demo-fresh") }));
    expect(plan).toMatchObject({ source: "sample", scenario: "demo-fresh" });
    expect(await plan.input()).toEqual({ kind: "image_upload", bytes: upload.bytes, mime: "image/jpeg", filename: "a.jpg" });
  });

  it("refuses a picture that matches no example, and treats a matcher failure as no match", async () => {
    const refused = { kind: "refused", code: "offline", reason: OFFLINE_PICTURE_REASON };
    expect(await planTrace(upload, {}, { findExample: finds(null) })).toEqual(refused);
    expect(await planTrace(upload, {}, { findExample: async () => Promise.reject(new Error("worker died")) })).toEqual(refused);
  });

  it("passes the client's signal to the matcher", async () => {
    const findExample = finds(null);
    const signal = new AbortController().signal;
    await planTrace(upload, {}, { findExample, signal });
    expect(findExample).toHaveBeenCalledWith(upload.bytes, signal);
  });
});

describe("planTrace with keys (live)", () => {
  it("sends a pasted link and an upload to live mode, without matching against the examples", async () => {
    const findExample = finds("demo-eiffel");
    const pasted = run(await planTrace(link, KEYS, { findExample }));
    expect(pasted.source).toBe("live");
    expect(await pasted.input()).toEqual({ kind: "x_url", url: link.url });

    const eiffel = run(await planTrace({ kind: "link", linkKind: "x_post", url: EIFFEL_POST }, KEYS));
    expect(eiffel.source).toBe("live");

    const uploaded = run(await planTrace(upload, KEYS, { findExample }));
    expect(uploaded.source).toBe("live");
    expect(await uploaded.input()).toMatchObject({ kind: "image_upload", filename: "a.jpg" });
    expect(findExample).not.toHaveBeenCalled();
  });

  it("does not run a provisional chip even with keys", async () => {
    const lookup = lookupIn(confirmed());
    expect(await planTrace({ kind: "chip", id: "c3" }, KEYS, { lookup })).toMatchObject({ kind: "refused", code: "unconfirmed" });
    expect(await planTrace({ kind: "chip", id: "c3" }, {}, { lookup })).toMatchObject({ kind: "refused", code: "offline" });
  });

  it("runs a confirmed chip from its stored link, showing the chip's label in place of it", async () => {
    const [post, photo] = confirmed();
    const plan = run(await planTrace({ kind: "chip", id: post.id }, KEYS, { lookup: lookupIn([post, photo]) }));
    expect(plan).toMatchObject({ source: "live", inputLabel: post.note });
    expect(await plan.input()).toEqual({ kind: "x_url", url: post.source === "live" ? post.link : "" });
  });

  it("passes the upload time of a photo to core, so a later mirror is not the earliest copy", async () => {
    const [, photo] = confirmed();
    const plan = run(await planTrace({ kind: "chip", id: "c2" }, KEYS, { lookup: lookupIn([photo]) }));
    expect(await plan.input()).toEqual({ kind: "image_url", url: "https://example.com/a.jpg", posted_at: "2026-12-06T23:46:15Z" });
  });

  it("keeps the offline examples offline even when keys are set", async () => {
    expect(await planTrace({ kind: "chip", id: "demo-eiffel" }, KEYS)).toMatchObject({ source: "sample" });
  });
});
