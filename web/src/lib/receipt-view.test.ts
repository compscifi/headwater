import { describe, expect, it } from "vitest";

import { foldEvents } from "./receipt-view";

const desearch = { name: "Desearch", netuid: 22 };

describe("foldEvents", () => {
  it("attaches recorded calls to the row that cites them", () => {
    const view = foldEvents([
      { type: "row_started", rowId: "origin", label: "Earliest copy", subnet: desearch },
      { type: "call_recorded", callId: "c1", subnet: desearch, platform: "X", rawResponseUrl: "/api/raw/c1" },
      { type: "row_result", rowId: "origin", summary: "Found", callIds: ["c1", "missing"] },
      { type: "done" },
    ]);
    expect(view.outcome).toEqual({ kind: "done" });
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]?.calls.map((c) => c.callId)).toEqual(["c1"]);
  });

  it("drops raw links that do not point at the app's raw route", () => {
    const view = foldEvents([
      { type: "row_started", rowId: "r", label: "Row" },
      { type: "call_recorded", callId: "bad", subnet: desearch, rawResponseUrl: "javascript:alert(1)" },
      { type: "row_result", rowId: "r", summary: "s", callIds: ["bad"] },
    ]);
    expect(view.rows[0]?.calls).toEqual([]);
    expect(view.outcome).toEqual({ kind: "running" });
  });

  it("reports an unavailable pipeline", () => {
    expect(foldEvents([{ type: "unavailable", reason: "Not connected." }])).toMatchObject({
      rows: [],
      outcome: { kind: "unavailable", reason: "Not connected." },
    });
  });

  it("keeps the source, the raw documents carried by the stream and the finished receipt", () => {
    const raw = { call_id: "c1", response: { status: 200 } };
    const view = foldEvents([
      { type: "receipt_started", receiptId: "rcpt_1", source: "sample" },
      { type: "call_recorded", callId: "c1", subnet: desearch, rawResponseUrl: "/api/raw/rcpt_1/c1", raw },
      { type: "done" },
    ]);
    expect(view.source).toBe("sample");
    expect(view.raws).toEqual({ c1: raw });
    expect(view.receipt).toBeUndefined();
  });
});
