import { parseReceipt, type TraceFn } from "./receipt.js";
import type { GoldenCase } from "./schema.js";
import { scoreCase } from "./score.js";
import { type CaseResult, receiptCost } from "./summary.js";

/** How long after the timeout core gets to return its partial receipt before the harness stops waiting. */
export const DEFAULT_GRACE_MS = 10_000;

/** Rejects when the signal aborts: a backstop for a trace that ignores its own signal. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal, onAbort: () => Error): Promise<T> {
  if (signal.aborted) return Promise.reject(onAbort());
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(onAbort());
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", abort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(e);
      },
    );
  });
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
    category: c.category,
    kind: c.scoring.kind,
    input_kind: c.trace_input.kind,
    receipt_mode: null,
    timings: null,
    cost: null,
    drift: null,
    receipt: null,
  };
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const signal = AbortSignal.timeout(timeoutMs);
  const backstop = AbortSignal.timeout(timeoutMs + graceMs);
  let value: unknown;
  try {
    value = await raceAbort(
      trace(c.trace_input, { signal }),
      backstop,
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
