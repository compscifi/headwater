import { encodeEvent } from "@/lib/sse";
import type { TraceEvent } from "@/lib/trace-events";
import {
  MAX_UPLOAD_BYTES,
  NOT_AN_IMAGE,
  parseLink,
  parseUpload,
  SNIFF_BYTES,
  sniffImageType,
  traceJsonBody,
  type ParseResult,
} from "@/lib/trace-input";
import { planTrace, type TraceRequest } from "@/server/plan";
import { clientIp, createRateLimiter } from "@/server/rate-limit";
import { produceTrace } from "@/server/trace-producer";

// Runs on the Node.js runtime (the default; an explicit `runtime` export is
// rejected when cacheComponents is on).
export const maxDuration = 60;

/**
 * Live traces call paid subnets, so they are capped hard. A sample replay calls none and costs a little local
 * CPU, so it gets its own, much higher cap: a judge comparing both examples on two screens never meets it.
 */
export const TRACE_LIMITS = { live: { limit: 10, windowMs: 10 * 60 * 1000 }, sample: { limit: 120, windowMs: 10 * 60 * 1000 } } as const;
const limiters = { live: createRateLimiter(TRACE_LIMITS.live), sample: createRateLimiter(TRACE_LIMITS.sample) };
const MAX_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;

function jsonError(status: number, error: string, headers?: HeadersInit) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

type ReadResult = { ok: true; request: TraceRequest } | { ok: false; error: string };

function fromParsed(parsed: ParseResult): ReadResult {
  if (!parsed.ok) return parsed;
  if (parsed.input.kind === "image_upload") return { ok: false, error: "No image was attached." };
  return { ok: true, request: { kind: "link", linkKind: parsed.input.kind, url: parsed.input.url } };
}

async function readInput(request: Request): Promise<ReadResult> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return { ok: false, error: "No image was attached." };
    // The declared type is whatever the client says; the leading bytes decide.
    const header = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
    const type = sniffImageType(header);
    const parsed = parseUpload({ name: file.name, size: file.size, type: type ?? "" });
    if (!parsed.ok || !type) return parsed.ok ? { ok: false, error: NOT_AN_IMAGE } : parsed;
    return { ok: true, request: { kind: "upload", bytes: new Uint8Array(await file.arrayBuffer()), mime: type, name: file.name } };
  }
  if (contentType.startsWith("application/json")) {
    const body = traceJsonBody.safeParse(await request.json());
    if (!body.success) return { ok: false, error: "Send a JSON body with a \"link\" or a \"chip\" field." };
    if ("chip" in body.data) return { ok: true, request: { kind: "chip", id: body.data.chip } };
    return fromParsed(parseLink(body.data.link));
  }
  return { ok: false, error: "Send JSON or multipart form data." };
}

function minutes(seconds: number): string {
  const n = Math.max(1, Math.ceil(seconds / 60));
  return n === 1 ? "1 minute" : `${n} minutes`;
}

export async function POST(request: Request) {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return jsonError(413, "Images up to 4 MB can be uploaded.");
  }

  let parsed: ReadResult;
  try {
    parsed = await readInput(request);
  } catch {
    return jsonError(400, "The request body could not be read.");
  }
  if (!parsed.ok) return jsonError(400, parsed.error);

  // A request this deployment cannot run is answered plainly and costs nothing, so it is not counted.
  const plan = planTrace(parsed.request);
  if (plan.kind === "unavailable") return streamResponse(unavailableStream(plan.reason));

  // Only valid input counts: a typo costs nothing. Sample replays and live traces are counted apart.
  const limit = limiters[plan.source](clientIp(request.headers));
  if (!limit.allowed) {
    return jsonError(
      429,
      `Too many traces from this address. Try again in ${minutes(limit.retryAfterSeconds)}.`,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort());
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: TraceEvent) => {
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(encodeEvent(event)));
      };
      try {
        for await (const event of produceTrace(plan, abort.signal)) send(event);
      } catch {
        send({ type: "error", message: "The trace stopped unexpectedly." });
      } finally {
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return streamResponse(stream);
}

function streamResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

function unavailableStream(reason: string): ReadableStream<Uint8Array> {
  const body = new TextEncoder().encode(encodeEvent({ type: "unavailable", reason }));
  return new ReadableStream({
    start(controller) {
      controller.enqueue(body);
      controller.close();
    },
  });
}
