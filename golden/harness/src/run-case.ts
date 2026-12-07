import { parseReceipt, type TraceFn } from "./receipt.js";
import type { GoldenCase } from "./schema.js";
import { scoreCase } from "./score.js";
import { type CaseResult, receiptCost } from "./summary.js";

/**
 * Rejects when the signal aborts, so the harness records a timeout even if the trace
 * ignores the signal. Core stops its own calls only once it accepts the signal.
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

const message = (err: unknown): string => (err instanceof Error ? `${err.name === "TimeoutError" ? "timeout: " : ""}${err.message}` : String(err));

/** Runs one case: trace (only `trace_input` is passed), validate against core's schema, score. */
export async function runCase(c: GoldenCase, trace: TraceFn, maxToleranceDays: number, timeoutMs: number): Promise<CaseResult> {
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
  let value: unknown;
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    value = await raceAbort(trace(c.trace_input, { signal }), signal);
  } catch (err) {
    return { ...base, status: "error", score: null, latency_ms: elapsed(), error: message(err) };
  }
  const latency = elapsed();
  const parsed = parseReceipt(value);
  if (!parsed.ok) {
    return { ...base, status: "error", score: null, latency_ms: latency, error: parsed.error, invalid_receipt: value };
  }
  const { receipt } = parsed;
  return {
    ...base,
    status: "done",
    score: scoreCase(c, receipt, maxToleranceDays),
    latency_ms: latency,
    receipt_mode: receipt.mode,
    timings: receipt.timings,
    cost: receiptCost(receipt),
    drift: { state: receipt.drift.state, label: receipt.drift.label },
    error: null,
    receipt,
  };
}
