import { describe, expect, it } from "vitest";

import { foldLine, parseCandidate } from "./live-line";
import { springGeometry, SPRING_R } from "./spring";
import type { TraceEvent } from "./trace-events";

const TRACED = "2026-11-20T14:05:00Z";

const candidate = (id: string, posted_at: string) => ({
  platform: "x",
  subnet: "desearch",
  netuid: 22,
  call_id: `c_${id}`,
  related_call_ids: [] as string[],
  author: `example_${id}`,
  posted_at,
  caption: `caption ${id}`,
  media_url: `https://example.org/${id}.jpg`,
  url: `https://x.com/example_${id}/status/1`,
});

const started = (id: string, posted_at: string, withData = true): TraceEvent =>
  ({ type: "row_started", rowId: `copy.${id}`, label: `Comparing ${id}`, ...(withData ? { data: candidate(id, posted_at) } : {}) }) as TraceEvent;

const result = (id: string, posted_at: string, verified: boolean): TraceEvent => ({
  type: "row_result",
  rowId: `copy.${id}`,
  summary: verified ? "Same image" : "Not the same image",
  callIds: [`c_${id}`],
  data: {
    ...candidate(id, posted_at),
    subnet: "desearch",
    netuid: 22,
    call_id: `c_${id}`,
    raw_response_url: `/api/raw/r1/c_${id}`,
    related_call_ids: [],
    state: "result",
    reason: null,
    copy_id: id,
    image_note: null,
    match: verified
      ? { method: "orb_ransac", phash_distance: 20, dhash_distance: 18, inliers: 700, inlier_ratio: 0.9, verified: true, reason: "same" }
      : { method: "none", phash_distance: 30, dhash_distance: 28, inliers: 4, inlier_ratio: 0.1, verified: false, reason: "different" },
  },
});

const opening: TraceEvent[] = [
  { type: "receipt_started", receiptId: "r1", source: "sample" },
  { type: "row_started", rowId: "viral_post", label: "Reading the post" },
  {
    type: "row_result",
    rowId: "viral_post",
    summary: "Done",
    callIds: ["c001"],
    data: {
      platform: "x",
      subnet: "desearch",
      netuid: 22,
      call_id: "c001",
      raw_response_url: "/api/raw/r1/c001",
      related_call_ids: [],
      state: "result",
      reason: null,
      url: "https://x.com/example_viral/status/1",
      author: "example_viral",
      posted_at: TRACED,
      caption: "BREAKING",
      media_url: "https://example.org/viral.jpg",
    },
  },
];

describe("parseCandidate", () => {
  it("accepts the candidate core sends on row_started", () => {
    expect(parseCandidate(candidate("a", "2026-02-02T18:20:00Z"))).toMatchObject({ platform: "x", author: "example_a" });
  });

  it("refuses data without a usable date, or none at all", () => {
    expect(parseCandidate(undefined)).toBeNull();
    expect(parseCandidate({ platform: "x", posted_at: "not a date" })).toBeNull();
    expect(parseCandidate({ platform: "x" })).toBeNull();
  });
});

describe("foldLine", () => {
  it("puts a checking copy at its own date, between the confirmed ones", () => {
    const line = foldLine([
      ...opening,
      started("old", "2026-02-02T18:20:00Z"),
      started("mid", "2026-10-30T07:45:00Z"),
      started("new", "2026-11-20T12:30:00Z"),
      result("old", "2026-02-02T18:20:00Z", true),
      result("new", "2026-11-20T12:30:00Z", true),
    ]);
    expect(line.stops.map((s) => [s.key, s.status])).toEqual([
      ["old", "confirmed"],
      ["mid", "checking"],
      ["new", "confirmed"],
    ]);
    expect(line.checked).toBe(2);
    expect(line.total).toBe(3);
  });

  it("a checking stop names the subnet and the call that found it, from the moment it appears", () => {
    const line = foldLine([...opening, started("old", "2026-02-02T18:20:00Z")]);
    expect(line.stops[0].row).toMatchObject({ platform: "X", source: "SN22 Desearch", callIds: ["c_old"] });
    const bare = foldLine([...opening, { type: "row_started", rowId: "copy.b", label: "Comparing b", data: { platform: "x", posted_at: "2026-02-02T18:20:00Z" } }]);
    expect(bare.stops[0].row).toMatchObject({ source: null, callIds: [] });
  });

  it("moves a copy that is not the same image off the line, to the set-aside list", () => {
    const line = foldLine([...opening, started("x1", "2026-11-15T10:00:00Z"), result("x1", "2026-11-15T10:00:00Z", false)]);
    expect(line.stops).toEqual([]);
    expect(line.setAside.map((r) => r.key)).toEqual(["x1"]);
  });

  it("without candidate data draws nothing until the result, then places the copy", () => {
    const pending = foldLine([...opening, started("a", "2026-02-02T18:20:00Z", false)]);
    expect(pending.stops).toEqual([]);
    expect(pending.total).toBe(1);
    const done = foldLine([...opening, started("a", "2026-02-02T18:20:00Z", false), result("a", "2026-02-02T18:20:00Z", true)]);
    expect(done.stops.map((s) => s.status)).toEqual(["confirmed"]);
  });

  it("labels raw links from the stream's own calls, method and path", () => {
    const line = foldLine([
      ...opening,
      {
        type: "call_recorded",
        callId: "c003",
        subnet: { name: "Desearch", netuid: 22 },
        rawResponseUrl: "/api/raw/r1/c003",
        raw: { mode: "fixture", request: { method: "GET", url: "https://api.desearch.ai/twitter?query=a&start_date=2026-11-19T14:05:00Z" } },
      },
      { type: "row_result", rowId: "trace.desearch_x.1d.0", summary: "Done", callIds: ["c003"], data: { count: 2 } },
    ]);
    expect(line.calls[0]).toMatchObject({ endpoint: "GET /twitter", mode: "fixture" });
    expect(line.windows).toEqual([{ label: "1d", start: "2026-11-19T14:05:00Z" }]);
  });
});

describe("the offline note", () => {
  it("comes from receipt_started, and is null when the server sent none", () => {
    const note = "Your picture matched this example's image, so this is its offline trace.";
    expect(foldLine([{ type: "receipt_started", receiptId: "r1", source: "sample", note }]).note).toBe(note);
    expect(foldLine([{ type: "receipt_started", receiptId: "r1", source: "sample" }]).note).toBeNull();
  });
});

describe("the gauge", () => {
  it("the number changes only on a confirmed copy", () => {
    const events: TraceEvent[] = [
      ...opening,
      started("new", "2026-11-20T12:30:00Z"),
      started("lighthouse", "2025-12-01T10:00:00Z"),
      started("old", "2026-02-02T18:20:00Z"),
      result("new", "2026-11-20T12:30:00Z", true),
      // Older than anything confirmed, but not the same image: the number must not move.
      result("lighthouse", "2025-12-01T10:00:00Z", false),
      started("mid", "2026-10-30T07:45:00Z"),
      result("old", "2026-02-02T18:20:00Z", true),
      // Confirmed but later than the best so far: the number stays.
      result("mid", "2026-10-30T07:45:00Z", true),
    ];
    const NOW = Date.parse("2026-12-08T00:00:00Z");
    let previous = foldLine(events.slice(0, 0), NOW).best;
    const changedAt: number[] = [];
    for (let i = 1; i <= events.length; i++) {
      const best = foldLine(events.slice(0, i), NOW).best;
      if (JSON.stringify(best) !== JSON.stringify(previous)) {
        const event = events[i - 1];
        // Every change is a row_result for a copy our own image match confirmed.
        expect(event.type).toBe("row_result");
        expect(event.type === "row_result" && event.rowId.startsWith("copy.")).toBe(true);
        expect((event as { data: { match: { verified: boolean } } }).data.match.verified).toBe(true);
        changedAt.push(i - 1);
      }
      previous = best;
    }
    expect(changedAt.map((i) => (events[i] as { rowId: string }).rowId)).toEqual(["copy.new", "copy.old"]);
    expect(previous).toMatchObject({ key: "old", gap: "9 months", who: "example_old" });
  });
});

describe("the spring mark", () => {
  it("is the same for the same receipt and differs between receipts", () => {
    expect(springGeometry("rcpt_a")).toEqual(springGeometry("rcpt_a"));
    expect(springGeometry("rcpt_a")).not.toEqual(springGeometry("rcpt_b"));
  });

  it("draws 3 or 4 contours, and the stream starts at the circle's bottom edge", () => {
    for (const seed of ["rcpt_a", "rcpt_b", "demo-eiffel", "rcpt_mxegj6oi_e2bbe212"]) {
      const g = springGeometry(seed);
      expect(g.contours.length).toBeGreaterThanOrEqual(3);
      expect(g.contours.length).toBeLessThanOrEqual(4);
      expect(g.stream.startsWith(`M32 ${Number((g.cy + SPRING_R).toFixed(1))}`)).toBe(true);
      for (const d of g.contours) {
        const ys = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).filter((_, i) => i % 2 === 1);
        expect(Math.max(...ys)).toBeLessThanOrEqual(64);
        expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
