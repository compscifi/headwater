/**
 * The harness reads core's receipt directly: the zod schema is imported from
 * `@headwater/core` (a file dependency on ../../core), never copied, and every
 * receipt is parsed at runtime before it is scored.
 */
import { Receipt } from "@headwater/core";
import type { TraceInput } from "./schema.js";

export { Receipt };
export type { CallRecord, Copy, Headwater } from "@headwater/core";

export interface TraceOptions {
  /** Hard stop for one receipt; the harness records a timeout as an error. */
  signal: AbortSignal;
}

/** What the harness calls. It never passes the expected answer. */
export type TraceFn = (input: TraceInput, options: TraceOptions) => Promise<unknown>;

export type ParsedReceipt = { ok: true; receipt: Receipt } | { ok: false; error: string };

/** A receipt that does not match core's schema is an error, never "nothing found". */
export function parseReceipt(value: unknown): ParsedReceipt {
  const result = Receipt.safeParse(value);
  if (result.success) return { ok: true, receipt: result.data };
  const issues = result.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
  return { ok: false, error: `invalid receipt: ${issues}` };
}
