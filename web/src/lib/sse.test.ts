import { describe, expect, it } from "vitest";

import { createSseParser, encodeEvent } from "./sse";
import type { TraceEvent } from "./trace-events";

const events: TraceEvent[] = [
  { type: "row_started", rowId: "origin", label: "Earliest copy", subnet: { name: "Desearch", netuid: 22 } },
  { type: "row_result", rowId: "origin", summary: "Line one\nline two", callIds: ["c1"] },
  { type: "done" },
];

describe("SSE codec", () => {
  it("round-trips events through one chunk", () => {
    const parse = createSseParser();
    expect(parse(events.map(encodeEvent).join(""))).toEqual(events);
  });

  it("reassembles events split across arbitrary chunk boundaries", () => {
    const wire = events.map(encodeEvent).join("");
    const parse = createSseParser();
    const received: TraceEvent[] = [];
    for (let i = 0; i < wire.length; i += 7) received.push(...parse(wire.slice(i, i + 7)));
    expect(received).toEqual(events);
  });

  it("accepts CRLF line endings and skips comments, junk and unknown types", () => {
    const parse = createSseParser();
    const wire =
      ": keep-alive\r\n\r\n" +
      "data: not json\r\n\r\n" +
      'data: {"type":"mystery"}\r\n\r\n' +
      'event: unavailable\r\ndata: {"type":"unavailable","reason":"x"}\r\n\r\n';
    expect(parse(wire)).toEqual([{ type: "unavailable", reason: "x" }]);
  });
});
