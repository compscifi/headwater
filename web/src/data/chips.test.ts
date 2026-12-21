import { describe, expect, it } from "vitest";

import golden from "../../../golden/chips.json";
import { buildChips, chipById, publicChips } from "./chips";

const sample = [{ id: "s1", label: "S", note: "n", source: "sample", scenario: "demo-eiffel" }];
const entry = { id: "g1", label: "G", display_label: "X post, Mar 2023", link: "https://x.com/a/status/1", provisional: true };

describe("golden chips", () => {
  it("loads every golden chip with its display_label as the note", () => {
    for (const g of golden.chips) {
      const chip = chipById(g.id);
      expect(chip).toMatchObject({ source: "live", label: g.label, note: g.display_label });
    }
    expect(chipById("demo-eiffel")?.source).toBe("sample");
    expect(chipById("no-such-chip")).toBeUndefined();
  });

  it("keeps links and source urls out of the browser list", () => {
    const json = JSON.stringify(publicChips(true));
    for (const g of golden.chips) {
      expect(json).not.toContain(g.link);
      expect(json).not.toContain(g.source.url);
    }
    for (const c of publicChips(true)) expect(Object.keys(c).sort()).toEqual(["id", "label", "locked", "note", "runnable", "source"]);
  });

  it("makes live chips runnable only with keys, and never while provisional", () => {
    const off = publicChips(false);
    expect(off.filter((c) => c.source === "live").every((c) => !c.runnable && c.locked === "needs_keys")).toBe(true);
    expect(off.filter((c) => c.source === "sample").every((c) => c.runnable && c.locked === null)).toBe(true);
    const on = publicChips(true);
    for (const g of golden.chips) {
      const chip = on.find((c) => c.id === g.id);
      expect(chip?.runnable).toBe(!g.provisional);
      expect(chip?.locked).toBe(g.provisional ? "unconfirmed" : null);
    }
    expect(on.filter((c) => c.source === "sample").every((c) => c.runnable)).toBe(true);
  });

  it("says offline, never sample, demo or replayed, in anything a reader sees", () => {
    for (const chip of publicChips(false)) {
      expect(`${chip.label} ${chip.note}`).not.toMatch(/sample|demo|replay/i);
    }
  });

  it("does not expose provisional or posted_at to the browser", () => {
    expect(JSON.stringify(publicChips(true))).not.toContain("provisional");
    expect(JSON.stringify(publicChips(true))).not.toContain("posted_at");
  });
});

describe("buildChips", () => {
  it("rejects duplicate ids across sample and golden", () => {
    expect(() => buildChips(sample, { chips: [{ ...entry, id: "s1" }] })).toThrow(/Duplicate chip id: s1/);
  });

  it("rejects a golden link the trace cannot take", () => {
    expect(() => buildChips(sample, { chips: [{ ...entry, link: "https://example.com/story.html" }] })).toThrow(/cannot take/);
  });

  it("classifies and canonicalises a golden link, and keeps provisional and posted_at", () => {
    const [, chip] = buildChips(sample, {
      chips: [{ ...entry, link: "https://twitter.com/a/status/1?s=20", provisional: false, posted_at: "2026-12-06T23:46:15Z" }],
    });
    expect(chip).toMatchObject({ linkKind: "x_post", link: "https://x.com/a/status/1", provisional: false, postedAt: "2026-12-06T23:46:15Z" });
  });

  it("keeps posted_at on the server chip only", () => {
    const [, chip] = buildChips(sample, { chips: [{ ...entry, posted_at: "2026-12-06T23:46:15Z" }] });
    expect(chip).toMatchObject({ postedAt: "2026-12-06T23:46:15Z" });
  });

  it("rejects a malformed golden file", () => {
    expect(() => buildChips(sample, { chips: [{ ...entry, link: "not a url" }] })).toThrow();
    expect(() => buildChips(sample, { chips: [{ id: "g1" }] })).toThrow();
    expect(() => buildChips(sample, { chips: [] })).toThrow();
    expect(() => buildChips(sample, {})).toThrow();
  });
});
