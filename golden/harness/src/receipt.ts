/**
 * The slice of the core pipeline's receipt that the harness reads. The core
 * package's `Receipt` must be assignable to this; extra fields are carried
 * through into the results file untouched.
 */
import type { TraceInput } from "./schema.js";

export interface ReceiptCopy {
  platform: string;
  url: string | null;
  /** UTC ISO datetime of the post. */
  posted_at: string;
}

export interface ReceiptRow {
  platform: string;
  subnet: string;
  netuid: number;
  call_id: string;
  raw_response_url: string;
}

export interface ReceiptCall {
  call_id: string;
  subnet: string;
  netuid: number;
  latency_ms: number;
  /** Desearch reports this in `X-Desearch-Cost-Usd`; null where the subnet does not report cost. */
  cost_usd: number | null;
  status: "ok" | "timeout" | "error";
}

export interface Receipt {
  /** The ingested post, when the input was a post URL. */
  input: ReceiptCopy | null;
  /** Earliest confirmed copy older than the input, or null for "no earlier copy found". */
  headwater: ReceiptCopy | null;
  searched: {
    platforms: string[];
    window: { start: string; end: string };
    not_covered: string[];
  };
  rows: ReceiptRow[];
  calls: ReceiptCall[];
}

export interface TraceOptions {
  /** Hard stop for one receipt; the harness records a timeout as an error. */
  signal?: AbortSignal;
}

/** What `core` exports as `trace`. The harness never passes the expected answer. */
export type TraceFn = (input: TraceInput, options?: TraceOptions) => Promise<Receipt>;
