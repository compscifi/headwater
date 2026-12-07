import "server-only";

import type { TraceInput } from "@/lib/trace-input";
import type { TraceEvent } from "@/lib/trace-events";

/**
 * Produces the event stream for one trace. The pipeline in `core/` replaces
 * this body; the route and the browser hook stay as they are.
 */
export async function* produceTrace(
  input: TraceInput,
  signal: AbortSignal,
): AsyncGenerator<TraceEvent> {
  void input;
  if (signal.aborted) return;
  yield { type: "unavailable", reason: "The trace pipeline is not connected yet." };
}
