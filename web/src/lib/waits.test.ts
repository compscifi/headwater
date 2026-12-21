import type { Receipt } from "@headwater/core";
import { describe, expect, it } from "vitest";

import type { TraceEvent } from "./trace-events";
import {
  breakLine,
  breaksFromEvents,
  breaksFromReceipt,
  callCounts,
  currentWait,
  endLine,
  longWaitLine,
  openCalls,
  timeoutSeconds,
  waitLine,
} from "./waits";

const SN13 = { name: "Data Universe", netuid: 13 };
const SN22 = { name: "Desearch", netuid: 22 };
const SN64 = { name: "Chutes", netuid: 64 };

const started = (rowId: string, subnet?: { name: string; netuid: number | null }): TraceEvent => ({ type: "row_started", rowId, label: rowId, ...(subnet ? { subnet } : {}) });
const result = (rowId: string, summary = "Done"): TraceEvent => ({ type: "row_result", rowId, summary });
const recorded = (callId: string, subnet: { name: string; netuid: number | null }, raw: unknown): TraceEvent => ({
  type: "call_recorded",
  callId,
  subnet,
  rawResponseUrl: `/api/raw/r1/${callId}`,
  raw,
});
const noAnswer = (ms: number) => ({ response: null, error: `no answer within ${ms} ms` });

/** A live trace as the page sees it: events with the time each one arrived, in ms from the tap. */
function sequence(steps: [number, TraceEvent][]) {
  return { events: steps.map(([, e]) => e), times: steps.map(([t]) => t) };
}

describe("open calls and waits", () => {
  const { events, times } = sequence([
    [50, { type: "receipt_started", receiptId: "r1", source: "live" }],
    [100, started("describe", SN64)],
    [900, result("describe")],
    [1000, started("trace.du_x.30d", SN13)],
    [1000, started("trace.desearch_x.30d.0", SN22)],
    [1200, started("copy.c1")],
    [2600, result("trace.desearch_x.30d.0")],
  ]);

  it("are the subnet rows started and not yet answered, oldest first; copies are local and never wait", () => {
    expect(openCalls(events, times)).toEqual([{ rowId: "trace.du_x.30d", subnet: SN13, since: 1000 }]);
  });

  it("say nothing for the first 5 s, then name the call and its time, then say what came back is above", () => {
    const open = openCalls(events, times);
    expect(currentWait(open, 5900)).toBeNull();
    expect(currentWait(open, 6000)).toBeNull();
    const named = currentWait(open, 8200)!;
    expect(named.level).toBe("named");
    expect(waitLine(named)).toBe("Waiting on SN13 Data Universe · 7.2 s");
    const long = currentWait(open, 22_400)!;
    expect(long.level).toBe("long");
    expect(longWaitLine(long)).toBe("Still waiting on SN13 Data Universe (21 s). What came back is above.");
    expect(waitLine(long)).toBe("Waiting on SN13 Data Universe · 21.4 s");
  });

  it("end when the call answers", () => {
    const later = sequence([...events.map((e, i): [number, TraceEvent] => [times[i]!, e]), [30_000, result("trace.du_x.30d", "Data Universe (SN13) did not answer in time")]]);
    expect(openCalls(later.events, later.times)).toEqual([]);
    expect(currentWait([], 40_000)).toBeNull();
  });

  it("ignore an event with no arrival time", () => {
    expect(openCalls([started("trace.du_x.1d", SN13)], [])).toEqual([]);
  });
});

describe("timeouts as breaks on the line", () => {
  it("reads the seconds from what core stored, never a guess", () => {
    expect(timeoutSeconds("no answer within 30000 ms")).toBe(30);
    expect(timeoutSeconds("stopped after 54012 ms: the trace ran out of time")).toBe(54);
    expect(timeoutSeconds("fixture simulates a timeout")).toBeNull();
    expect(timeoutSeconds("HTTP 500: oops")).toBeNull();
    expect(timeoutSeconds(null)).toBeNull();
  });

  const events: TraceEvent[] = [
    recorded("c1_chutes", SN64, noAnswer(30_000)),
    recorded("c2_data_universe", SN13, noAnswer(40_000)),
    recorded("c3_desearch", SN22, { response: { status: 200, headers: {}, body: [] }, error: null }),
    recorded("c4_data_universe", SN13, noAnswer(40_000)),
    recorded("c5_desearch", SN22, { response: null, error: "HTTP 500: down" }),
    recorded("c6_chutes", SN64, { response: null, error: "fixture simulates a timeout" }),
  ];

  it("draws one break per subnet and wait, in the order they came back, with every unanswered call behind it", () => {
    const breaks = breaksFromEvents(events);
    expect(breaks.map(breakLine)).toEqual(["No answer from SN64 in 30 s", "No answer from SN13 in 40 s · 2 calls", "No answer from SN64"]);
    expect(breaks[1]!.callIds).toEqual(["c2_data_universe", "c4_data_universe"]);
  });

  it("keeps the same breaks, under the same keys, when the receipt replaces the stream", () => {
    const call = (call_id: string, subnet: string, netuid: number, outcome: string, error: string | null) => ({ call_id, subnet, netuid, outcome, error });
    const receipt = {
      calls: [
        call("c1_chutes", "chutes", 64, "timeout", "no answer within 30000 ms"),
        call("c2_data_universe", "data_universe", 13, "timeout", "no answer within 40000 ms"),
        call("c3_desearch", "desearch", 22, "ok", null),
        call("c4_data_universe", "data_universe", 13, "timeout", "no answer within 40000 ms"),
        call("c5_desearch", "desearch", 22, "http_error", "HTTP 500: down"),
        call("c6_chutes", "chutes", 64, "timeout", "fixture simulates a timeout"),
      ],
    } as unknown as Pick<Receipt, "calls">;
    expect(breaksFromReceipt(receipt)).toEqual(breaksFromEvents(events));
  });
});

describe("where an unfinished trace ends", () => {
  const events: TraceEvent[] = [
    { type: "receipt_started", receiptId: "r1", source: "live" },
    started("viral_post"),
    started("describe", SN64),
    result("describe"),
    started("trace.desearch_x.1d.0", SN22),
    started("trace.du_x.1d", SN13),
    started("trace.desearch_x.30d.0", SN22),
    started("trace.du_x.30d", SN13),
    result("trace.desearch_x.1d.0"),
    result("trace.du_x.1d"),
    started("copy.c1"),
    result("copy.c1"),
  ];

  it("counts subnet calls made and come back, never the local work", () => {
    expect(callCounts(events)).toEqual({ made: 5, back: 3 });
  });

  it("says when the connection closed, on a live run, and what came back", () => {
    expect(endLine("closed", callCounts(events), 14_300)).toBe("The connection closed at 14 s. 3 of 5 calls came back; they are above.");
    expect(endLine("stopped", callCounts(events), 23_000)).toBe("You stopped the trace at 23 s. 3 of 5 calls came back; they are above.");
    expect(endLine("failed", { made: 1, back: 1 }, 2_000)).toBe("The trace stopped at 2 s. 1 of 1 call came back; it is above.");
  });

  it("leaves the time out where none is measured, and says so plainly when nothing came back", () => {
    expect(endLine("closed", callCounts(events), null)).toBe("The connection closed. 3 of 5 calls came back; they are above.");
    expect(endLine("closed", { made: 4, back: 0 }, 9_000)).toBe("The connection closed at 9 s. None of the 4 calls had come back.");
    expect(endLine("stopped", { made: 0, back: 0 }, 400)).toBe("You stopped the trace at 0 s. No subnet had been called yet.");
  });
});
