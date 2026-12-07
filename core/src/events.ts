import type { CallRecord, Receipt, ReceiptInput, RowState } from "./schema.ts";

/**
 * Row ids, stable across a run so the UI can update a row in place:
 * viral_post, describe, headwater, drift, text_check, amplifiers,
 * trace.<source>.<window label>[.<query index>] (e.g. trace.desearch_x.7d.0, trace.du_reddit.30d, trace.desearch_web.1),
 * copy.<copy_id>.
 */
export type RowId = string;

export type TraceEvent =
  | { type: "receipt_started"; receipt_id: string; input: ReceiptInput; at: string }
  | { type: "row_started"; row: RowId; label: string; at: string }
  | {
      type: "row_result";
      row: RowId;
      state: RowState;
      reason: string | null;
      call_ids: string[];
      /** The finished row object (e.g. a Copy or the Drift row) when the row maps to one. */
      data?: unknown;
      at: string;
    }
  | { type: "call_recorded"; call: CallRecord }
  | { type: "note"; text: string; at: string }
  | { type: "done"; receipt: Receipt; at: string };

export type TraceEventHandler = (event: TraceEvent) => void;
