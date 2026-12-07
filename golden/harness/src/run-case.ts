import { parseReceipt, type TraceFn } from "./receipt.js";
import type { GoldenCase } from "./schema.js";
import { scoreCase } from "./score.js";
import { splitOf } from "./split.js";
import { type CaseResult, receiptCost } from "./summary.js";

/** How long after the timeout core gets to return its partial receipt before the harness stops waiting. */
export const DEFAULT_GRACE_MS = 10_000;

/**
 * Rejects `ms` after the call: a backstop for a trace that ignores its own signal. The timer is a plain
 * ref'd `setTimeout`, so it keeps Node's event loop alive; `AbortSignal.timeout` does not, and a trace
 * awaiting a promise with no pending I/O would otherwise let the process exit mid-run.
 */
function withBackstop<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const backstop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([promise, backstop]).finally(() => clearTimeout(timer));
}

const message = (err: unknown): string => (err instanceof Error ? `${err.name === "TimeoutError" ? "timeout: " : ""}${err.message}` : String(err));

/**
 * Runs one case: trace (only `trace_input` is passed), validate against core's schema, score.
 *
 * The timeout reaches core as `signal`, which stops calls in flight and sends nothing new; core then
 * returns a partial receipt. A timed-out case is an error (a miss in the hit rate), but its partial
 * receipt is kept so the calls it did pay for are still counted.
 */
export async function runCase(
  c: GoldenCase,
  trace: TraceFn,
  maxToleranceDays: number,
  timeoutMs: number,
  graceMs = DEFAULT_GRACE_MS,
): Promise<CaseResult> {
  const base = {
    id: c.id,
    split: splitOf(c),
    category: c.category,
    kind: c.scoring.kind,
    input_kind: c.trace_input.kind,
    media_type: c.media.type,
    receipt_mode: null,
    timings: null,
    cost: null,
    drift: null,
    receipt: null,
  };
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const signal = AbortSignal.timeout(timeoutMs);
  let value: unknown;
  try {
    value = await withBackstop(
      trace(c.trace_input, { signal }),
      timeoutMs + graceMs,
      () => new Error(`timeout: no receipt ${graceMs} ms after the ${timeoutMs} ms limit; the trace did not stop on its signal`),
    );
  } catch (err) {
    return { ...base, status: "error", score: null, latency_ms: elapsed(), error: message(err) };
  }
  const timedOut = signal.aborted;
  const latency = elapsed();
  const parsed = parseReceipt(value);
  if (!parsed.ok) {
    return { ...base, status: "error", score: null, latency_ms: latency, error: parsed.error, invalid_receipt: value };
  }
  const { receipt } = parsed;
  const kept = {
    latency_ms: latency,
    receipt_mode: receipt.mode,
    timings: receipt.timings,
    cost: receiptCost(receipt),
    drift: { state: receipt.drift.state, label: receipt.drift.label },
    receipt,
  };
  if (timedOut) {
    return { ...base, ...kept, status: "error", score: null, error: `timeout: the ${timeoutMs} ms case limit passed and core cancelled the trace; partial receipt kept` };
  }
  return { ...base, ...kept, status: "done", score: scoreCase(c, receipt, maxToleranceDays), error: null };
}
