import { describe, expect, it } from "vitest";

import golden from "../../../golden/chips.json";
import { buildChips, chipById, linkKindOf, publicChips } from "./chips";

const sample = [{ id: "s1", label: "S", note: "n", source: "sample", scenario: "demo-eiffel" }];
const entry = { id: "g1", label: "G", display_label: "X post, Mar 2023", link: "https://x.com/a/status/1" };

describe("golden chips", () => {
  it("loads every golden chip with its display_label as the note", () => {
    for (const g of golden.chips) {
      const chip = chipById(g.id);
      expect(chip).toMatchObject({ source: "live", label: g.label, note: g.display_label, link: g.link });
    }
    expect(chipById("demo-eiffel")?.source).toBe("sample");
    expect(chipById("milton-space-maysak-2024")).toBeUndefined();
  });

  it("keeps links and source urls out of the browser list", () => {
    const json = JSON.stringify(publicChips(true));
    for (const g of golden.chips) {
      expect(json).not.toContain(g.link);
      expect(json).not.toContain(g.source.url);
    }
    for (const c of publicChips(true)) expect(Object.keys(c).sort()).toEqual(["id", "label", "note", "runnable", "source"]);
  });

  it("makes live chips runnable only with keys", () => {
    const off = publicChips(false);
    expect(off.filter((c) => c.source === "live").every((c) => !c.runnable)).toBe(true);
    expect(off.filter((c) => c.source === "sample").every((c) => c.runnable)).toBe(true);
    expect(publicChips(true).every((c) => c.runnable)).toBe(true);
  });
});

describe("linkKindOf", () => {
  it("detects direct image urls", () => {
    expect(linkKindOf("https://upload.wikimedia.org/wikipedia/commons/c/c4/x")).toBe("image");
    expect(linkKindOf("https://example.com/a/b.JPG?x=1")).toBe("image");
    expect(linkKindOf("https://example.com/a.webp")).toBe("image");
    expect(linkKindOf("https://x.com/a/status/1")).toBe("post");
    expect(linkKindOf("https://www.reddit.com/r/a/comments/1/t/")).toBe("post");
    expect(chipById("negative-commons-taitung-scale-2026")).toMatchObject({ linkKind: "image" });
    expect(chipById("pope-puffer-2023")).toMatchObject({ linkKind: "post" });
  });
});

describe("buildChips", () => {
  it("rejects duplicate ids across sample and golden", () => {
    expect(() => buildChips(sample, { chips: [{ ...entry, id: "s1" }] })).toThrow(/Duplicate chip id: s1/);
  });

  it("rejects a malformed golden file", () => {
    expect(() => buildChips(sample, { chips: [{ ...entry, link: "not a url" }] })).toThrow();
    expect(() => buildChips(sample, { chips: [{ id: "g1" }] })).toThrow();
    expect(() => buildChips(sample, { chips: [] })).toThrow();
    expect(() => buildChips(sample, {})).toThrow();
  });
});
