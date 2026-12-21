"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { createSseParser } from "@/lib/sse";
import { isTerminal, type TraceEvent } from "@/lib/trace-events";

export type TraceRequest = { link: string } | { chip: string } | { file: File };

/**
 * `times[i]` is when `events[i]` arrived and `startedAt` when the trace was asked for, both in `performance.now()`
 * time. The stream itself carries no times, so these are the only clock the page has for waits.
 */
type Streamed = { events: TraceEvent[]; times?: number[]; startedAt?: number };

export type TraceState =
  | { status: "idle" }
  | ({ status: "running" } & Streamed)
  | ({ status: "finished" } & Streamed)
  | { status: "rejected"; message: string; code?: string };

async function refusal(response: Response): Promise<{ message: string; code?: string }> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
      const code = "code" in body && typeof body.code === "string" ? body.code : undefined;
      return code ? { message: body.error, code } : { message: body.error };
    }
  } catch {
    // fall through to the generic message
  }
  return { message: `The trace could not start (HTTP ${response.status}).` };
}

function buildInit(request: TraceRequest, signal: AbortSignal): RequestInit {
  if ("file" in request) {
    const form = new FormData();
    form.append("file", request.file);
    return { method: "POST", body: form, signal };
  }
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify("chip" in request ? { chip: request.chip } : { link: request.link }),
    signal,
  };
}

const CLOSED_EARLY: TraceEvent = {
  type: "error",
  message: "The connection closed before the trace finished.",
  reason: "closed",
};

const STOPPED: TraceEvent = {
  type: "error",
  message: "You stopped the trace.",
  reason: "stopped",
};

/** Posts one trace request and folds the streamed events into state. */
export function useTrace() {
  const [state, setState] = useState<TraceState>({ status: "idle" });
  const controllerRef = useRef<AbortController | null>(null);
  const lastRef = useRef<TraceRequest | null>(null);
  // The run in progress, so stop() can end it with what has arrived.
  const runRef = useRef<{ events: TraceEvent[]; times: number[]; startedAt: number } | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const start = useCallback(async (request: TraceRequest) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    lastRef.current = request;
    const startedAt = performance.now();
    const events: TraceEvent[] = [];
    const times: number[] = [];
    runRef.current = { events, times, startedAt };
    setState({ status: "running", events: [], times: [], startedAt });

    const finish = (extra: TraceEvent | null) => {
      if (extra) {
        events.push(extra);
        times.push(performance.now());
      }
      runRef.current = null;
      setState({ status: "finished", events: [...events], times: [...times], startedAt });
    };

    try {
      const response = await fetch("/api/trace", buildInit(request, controller.signal));
      // A trace streams as text/event-stream; any JSON answer is a refusal, whatever its status.
      if (!response.ok || !response.body || (response.headers.get("content-type") ?? "").includes("application/json")) {
        runRef.current = null;
        setState({ status: "rejected", ...(await refusal(response)) });
        return;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const parse = createSseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (controller.signal.aborted) return;
        if (done) break;
        const batch = parse(value);
        if (batch.length === 0) continue;
        const at = performance.now();
        events.push(...batch);
        for (let i = 0; i < batch.length; i++) times.push(at);
        setState({ status: "running", events: [...events], times: [...times], startedAt });
      }
      finish(events.some(isTerminal) ? null : CLOSED_EARLY);
    } catch {
      if (controller.signal.aborted) return;
      finish(CLOSED_EARLY);
    }
  }, []);

  /** Ends the trace now: the request is cancelled and the line keeps what came back. */
  const stop = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    controllerRef.current?.abort();
    runRef.current = null;
    setState({ status: "finished", events: [...run.events, STOPPED], times: [...run.times, performance.now()], startedAt: run.startedAt });
  }, []);

  /** Runs the last request again. */
  const retry = useCallback(() => {
    if (lastRef.current) void start(lastRef.current);
  }, [start]);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    runRef.current = null;
    setState({ status: "idle" });
  }, []);

  return { state, start, reset, stop, retry };
}
