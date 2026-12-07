import type { SubnetRef, TraceEvent } from "./trace-events";

export type CallView = {
  callId: string;
  subnet: SubnetRef;
  platform?: string;
  rawResponseUrl: string;
};

export type RowView = {
  rowId: string;
  label: string;
  subnet?: SubnetRef;
  summary?: string;
  calls: CallView[];
};

export type Outcome =
  | { kind: "running" }
  | { kind: "done" }
  | { kind: "error"; message: string }
  | { kind: "unavailable"; reason: string };

export type ReceiptView = { rows: RowView[]; outcome: Outcome };

/** Raw responses are only ever served by this app's own route. */
const RAW_ROUTE = "/api/raw/";

export function foldEvents(events: readonly TraceEvent[]): ReceiptView {
  const rows = new Map<string, RowView>();
  const calls = new Map<string, CallView>();
  const callIdsByRow = new Map<string, string[]>();
  let outcome: Outcome = { kind: "running" };

  for (const event of events) {
    switch (event.type) {
      case "row_started":
        rows.set(event.rowId, {
          rowId: event.rowId,
          label: event.label,
          subnet: event.subnet,
          calls: [],
        });
        break;
      case "row_result": {
        const row = rows.get(event.rowId) ?? { rowId: event.rowId, label: event.rowId, calls: [] };
        rows.set(event.rowId, { ...row, summary: event.summary });
        callIdsByRow.set(event.rowId, event.callIds ?? []);
        break;
      }
      case "call_recorded":
        if (!event.rawResponseUrl.startsWith(RAW_ROUTE)) break;
        calls.set(event.callId, {
          callId: event.callId,
          subnet: event.subnet,
          platform: event.platform,
          rawResponseUrl: event.rawResponseUrl,
        });
        break;
      case "done":
        outcome = { kind: "done" };
        break;
      case "error":
        outcome = { kind: "error", message: event.message };
        break;
      case "unavailable":
        outcome = { kind: "unavailable", reason: event.reason };
        break;
    }
  }

  return {
    rows: [...rows.values()].map((row) => ({
      ...row,
      calls: (callIdsByRow.get(row.rowId) ?? [])
        .map((id) => calls.get(id))
        .filter((call): call is CallView => call !== undefined),
    })),
    outcome,
  };
}
