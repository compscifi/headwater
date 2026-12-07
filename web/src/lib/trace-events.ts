/**
 * Events streamed by `POST /api/trace`. The canonical receipt schema will live in
 * `core/`; this envelope only carries it to the browser.
 */
export type SubnetRef = {
  name: string;
  netuid: number;
};

export type TraceEvent =
  | { type: "row_started"; rowId: string; label: string; subnet?: SubnetRef }
  | { type: "row_result"; rowId: string; summary: string; data?: unknown; callIds?: string[] }
  | {
      type: "call_recorded";
      callId: string;
      subnet: SubnetRef;
      platform?: string;
      rawResponseUrl: string;
    }
  | { type: "done" }
  | { type: "error"; message: string }
  | { type: "unavailable"; reason: string };

export type TraceEventType = TraceEvent["type"];

const EVENT_TYPES: ReadonlySet<string> = new Set<TraceEventType>([
  "row_started",
  "row_result",
  "call_recorded",
  "done",
  "error",
  "unavailable",
]);

export function isTraceEvent(value: unknown): value is TraceEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    EVENT_TYPES.has(value.type)
  );
}

export function isTerminal(event: TraceEvent): boolean {
  return event.type === "done" || event.type === "error" || event.type === "unavailable";
}
