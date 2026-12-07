"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { createSseParser } from "@/lib/sse";
import { isTerminal, type TraceEvent } from "@/lib/trace-events";

export type TraceRequest = { link: string } | { chip: string } | { file: File };

export type TraceState =
  | { status: "idle" }
  | { status: "running"; events: TraceEvent[] }
  | { status: "finished"; events: TraceEvent[] }
  | { status: "rejected"; message: string };

async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // fall through to the generic message
  }
  return `The trace could not start (HTTP ${response.status}).`;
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
};

/** Posts one trace request and folds the streamed events into state. */
export function useTrace() {
  const [state, setState] = useState<TraceState>({ status: "idle" });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const start = useCallback(async (request: TraceRequest) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ status: "running", events: [] });

    const events: TraceEvent[] = [];
    try {
      const response = await fetch("/api/trace", buildInit(request, controller.signal));
      if (!response.ok || !response.body) {
        setState({ status: "rejected", message: await errorMessage(response) });
        return;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const parse = createSseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const batch = parse(value);
        if (batch.length === 0) continue;
        events.push(...batch);
        setState({ status: "running", events: [...events] });
      }
      const ended = events.some(isTerminal);
      setState({ status: "finished", events: ended ? events : [...events, CLOSED_EARLY] });
    } catch {
      if (controller.signal.aborted) return;
      setState({ status: "finished", events: [...events, CLOSED_EARLY] });
    }
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    setState({ status: "idle" });
  }, []);

  return { state, start, reset };
}
