import type { Receipt } from "@headwater/core";

import type { SubnetRef, TraceEvent, TraceSource } from "./trace-events";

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
  | { kind: "error"; message: string; reason?: "closed" | "stopped" }
  | { kind: "unavailable"; reason: string };

export type ReceiptView = {
  rows: RowView[];
  outcome: Outcome;
  /** Whether the subnet answers are read offline or live. Known once the trace starts. */
  source?: TraceSource;
  /** For a trace started from an example: its label, shown where the input link would be. */
  inputLabel?: string;
  /** The finished receipt, from the `done` event. */
  receipt?: Receipt;
  /** Stored raw documents carried in the stream, by call id. */
  raws: Record<string, unknown>;
};

/** Raw responses are only ever served by this app's own route. */
const RAW_ROUTE = "/api/raw/";

export function foldEvents(events: readonly TraceEvent[]): ReceiptView {
  const rows = new Map<string, RowView>();
  const calls = new Map<string, CallView>();
  const callIdsByRow = new Map<string, string[]>();
  const raws: Record<string, unknown> = {};
  let outcome: Outcome = { kind: "running" };
  let source: TraceSource | undefined;
  let inputLabel: string | undefined;
  let receipt: Receipt | undefined;

  for (const event of events) {
    switch (event.type) {
      case "receipt_started":
        source = event.source;
        inputLabel = event.inputLabel;
        break;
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
        if (event.raw !== undefined) raws[event.callId] = event.raw;
        calls.set(event.callId, {
          callId: event.callId,
          subnet: event.subnet,
          platform: event.platform,
          rawResponseUrl: event.rawResponseUrl,
        });
        break;
      case "done":
        outcome = { kind: "done" };
        receipt = event.receipt;
        break;
      case "error":
        outcome = event.reason ? { kind: "error", message: event.message, reason: event.reason } : { kind: "error", message: event.message };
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
    source,
    inputLabel,
    receipt,
    raws,
  };
}
