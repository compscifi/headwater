import { randomBytes } from "node:crypto";
import { AdapterCallError, type CallContext } from "../adapter.ts";
import { CallBudget } from "../budget.ts";
import type { TraceEvent } from "../events.ts";
import { httpFetchImage } from "../fetchImage.ts";
import type { CallRecord, RowState, SubnetName } from "../schema.ts";
import { DEFAULT_LIMITS, DEFAULT_STEP_TIMEOUTS_MS, type StepName, type TraceLimits, type TraceOptions } from "./types.ts";

export const CANCELLED = "the trace was cancelled by the caller";

export const SUBNET_LABEL: Record<SubnetName, string> = {
  desearch: "Desearch (SN22)",
  data_universe: "Data Universe (SN13)",
  chutes: "Chutes (SN64)",
  its_ai: "It's AI (SN32)",
  local: "Headwater (local)",
};

export function reasonFor(err: unknown): string {
  if (err instanceof AdapterCallError) {
    const name = SUBNET_LABEL[err.subnet];
    switch (err.kind) {
      case "timeout":
        return `${name} did not answer in time`;
      case "payment_required":
        return `${name} account is out of credits`;
      case "rate_limited":
        return `${name} rate limit reached`;
      case "http":
        return `${name} returned an error${err.call?.http_status ? ` (HTTP ${err.call.http_status})` : ""}`;
      case "network":
        return `Could not reach ${name}`;
      case "schema":
        return `${name} answered in a shape that did not match its documentation`;
      case "fixture_missing":
        return `No recorded fixture for this ${name} call`;
      case "budget":
        return `This receipt's call budget for ${name} was spent`;
      case "disabled":
        return `${name} is off`;
      case "not_sent":
        return `${name} call was ${err.message}`;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export async function mapPool<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Rejects as soon as `signal` aborts, even if `promise` never settles. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "the 365-day window", "the 180-day and 365-day windows". */
export function windowList(ws: readonly { label: string }[]): string {
  const names = ws.map((w) => w.label.replace(/d$/, "-day"));
  const joined = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `the ${joined} window${names.length === 1 ? "" : "s"}`;
}

/** Per-receipt state every step shares: the event stream, the call log, notes, the call budget and step deadlines. */
export class TraceRun {
  readonly opts: TraceOptions;
  readonly limits: TraceLimits;
  readonly stepTimeouts: Record<StepName, number>;
  readonly receiptId: string;
  readonly now: () => Date;
  readonly createdAt: Date;
  /** `opts.fetchImage`, or the guarded `httpFetchImage` when any adapter is live. Fixture runs pass URLs. */
  readonly fetchImage: NonNullable<TraceOptions["fetchImage"]> | null;
  readonly calls: CallRecord[] = [];
  readonly notes: string[] = [];
  readonly steps: { step: string; started_at: string; duration_ms: number }[] = [];
  private readonly t0 = performance.now();
  private readonly budget: CallBudget;
  private seq = 0;

  constructor(opts: TraceOptions) {
    this.opts = opts;
    this.limits = { ...DEFAULT_LIMITS, ...opts.limits };
    this.stepTimeouts = { ...DEFAULT_STEP_TIMEOUTS_MS, ...opts.stepTimeoutsMs };
    this.now = opts.now ?? (() => new Date());
    this.receiptId = opts.receiptId ?? `rcpt_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
    this.createdAt = this.now();
    this.budget = new CallBudget(opts.budget);
    const live = Object.values(opts.adapters).some((a) => a?.mode === "live");
    this.fetchImage = opts.fetchImage === undefined ? (live ? httpFetchImage : null) : opts.fetchImage;
  }

  get adapters() {
    return this.opts.adapters;
  }

  get cancelled(): boolean {
    return this.opts.signal?.aborted ?? false;
  }

  elapsedMs(): number {
    return Math.round(performance.now() - this.t0);
  }

  at(): string {
    return this.now().toISOString();
  }

  emit(event: TraceEvent): void {
    try {
      this.opts.onEvent?.(event);
    } catch {
      // A broken listener must not break the receipt.
    }
  }

  readonly note = (text: string): void => {
    if (this.notes.includes(text)) return;
    this.notes.push(text);
    this.emit({ type: "note", text, at: this.at() });
  };

  rowStarted(row: string, label: string, data?: unknown): void {
    this.emit({ type: "row_started", row, label, ...(data === undefined ? {} : { data }), at: this.at() });
  }

  rowResult(row: string, state: RowState, reason: string | null, callIds: string[], data?: unknown): void {
    this.emit({ type: "row_result", row, state, reason, call_ids: callIds, data, at: this.at() });
  }

  /** Emits a finished provenance row, linking its own call. */
  rowDone(row: string, value: { state: RowState; reason: string | null; call_id: string | null }): void {
    this.rowResult(row, value.state, value.reason, value.call_id ? [value.call_id] : [], value);
  }

  ctxFor(signal: AbortSignal): CallContext {
    return {
      receiptId: this.receiptId,
      rawStore: this.opts.rawStore,
      budget: this.budget,
      newCallId: (subnet) => this.nextCallId(subnet),
      onCall: (call) => this.recordCall(call),
      signal,
      now: this.now,
    };
  }

  /** Runs a step under its deadline. The signal also aborts when the caller cancels the whole trace. */
  async runStep<T>(name: StepName, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ac = new AbortController();
    const limit = this.stepTimeouts[name];
    const timer = setTimeout(() => ac.abort(new Error(`the ${name} step deadline (${limit} ms) passed`)), limit);
    const cancel = () => ac.abort(new Error(CANCELLED));
    if (this.opts.signal?.aborted) cancel();
    else this.opts.signal?.addEventListener("abort", cancel, { once: true });
    const started = this.now();
    const s0 = performance.now();
    try {
      return await fn(ac.signal);
    } finally {
      clearTimeout(timer);
      this.opts.signal?.removeEventListener("abort", cancel);
      this.steps.push({ step: name, started_at: started.toISOString(), duration_ms: Math.round(performance.now() - s0) });
    }
  }

  /** Local work (hashing an upload, reading pasted text) gets a call record too, so its row links a raw document. */
  async recordLocal(endpoint: string, payload: unknown): Promise<CallRecord> {
    const callId = this.nextCallId("local");
    const started = this.now();
    const request = { method: "LOCAL", url: endpoint, headers: {}, body: null };
    const { url } = await this.opts.rawStore.put({
      call_id: callId,
      receipt_id: this.receiptId,
      subnet: "local",
      netuid: null,
      mode: "local",
      fixture_source: null,
      recorded_at: started.toISOString(),
      request,
      response: { status: null, headers: {}, body: payload },
      error: null,
      redactions: [],
    });
    const call: CallRecord = {
      call_id: callId,
      subnet: "local",
      netuid: null,
      endpoint,
      request,
      http_status: null,
      outcome: "ok",
      attempts: 1,
      started_at: started.toISOString(),
      duration_ms: 0,
      cost_usd: null,
      cost_source: null,
      mode: "local",
      fixture_source: null,
      fixture_kind: null,
      raw_response_url: url,
      error: null,
    };
    this.recordCall(call);
    return call;
  }

  private nextCallId(subnet: SubnetName): string {
    return `c${String(++this.seq).padStart(3, "0")}_${subnet}`;
  }

  private recordCall(call: CallRecord): void {
    this.calls.push(call);
    this.emit({ type: "call_recorded", call });
  }
}
