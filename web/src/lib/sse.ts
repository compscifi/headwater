import { isTraceEvent, type TraceEvent } from "./trace-events";

export function encodeEvent(event: TraceEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Incremental Server-Sent Events parser. Feed it decoded text chunks as they
 * arrive; it returns every complete event and keeps the remainder buffered.
 * Frames whose data is not a known TraceEvent are dropped.
 */
export function createSseParser(): (chunk: string) => TraceEvent[] {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.replace(/\r\n?/g, "\n");
    const events: TraceEvent[] = [];
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) {
        try {
          const parsed: unknown = JSON.parse(data);
          if (isTraceEvent(parsed)) events.push(parsed);
        } catch {
          // A malformed frame is skipped; the stream continues.
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
    return events;
  };
}
