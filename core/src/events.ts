import type { CallRecord, Copy, Receipt, ReceiptInput, RowState } from "./schema.ts";

/**
 * Row ids, stable across a run so the UI can update a row in place:
 * viral_post, describe, headwater, drift, text_check, amplifiers,
 * trace.<source>.<window label>[.<query index>] (e.g. trace.desearch_x.7d.0, trace.du_reddit.30d, trace.desearch_web.1, trace.desearch_index.0),
 * copy.<copy_id>.
 */
export type RowId = string;

export type TraceEvent =
  | { type: "receipt_started"; receipt_id: string; input: ReceiptInput; at: string }
  | { type: "row_started"; row: RowId; label: string; /** For a `copy.*` row, a {@link CopyCandidate}. */ data?: unknown; at: string }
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

/** What `row_started` carries for a `copy.*` row: the candidate being compared and the subnet calls that found it, in the receipt's field names. */
export type CopyCandidate = Pick<
  Copy,
  "platform" | "subnet" | "netuid" | "call_id" | "related_call_ids" | "author" | "posted_at" | "caption" | "media_url" | "url"
>;

export type TraceEventHandler = (event: TraceEvent) => void;
