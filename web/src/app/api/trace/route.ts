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
import { hasLiveKeys, planTrace, type RefusalCode, type TraceRequest } from "@/server/plan";
import { clientIp, createRateLimiter, type RateLimitResult } from "@/server/rate-limit";
import { produceTrace } from "@/server/trace-producer";

// Runs on the Node.js runtime (the default; an explicit `runtime` export is
// rejected when cacheComponents is on).
// A live trace takes about 65 s: Data Universe alone can need 40 (see LIVE_SEARCH_MS). Over 60 s needs Fluid compute.
export const maxDuration = 120;

/**
 * Live traces call paid subnets, so they are capped hard. An offline run calls none and costs a little local
 * CPU, so it gets its own, much higher cap: a judge comparing both examples on two screens never meets it.
 */
export const TRACE_LIMITS = { live: { limit: 10, windowMs: 10 * 60 * 1000 }, sample: { limit: 120, windowMs: 10 * 60 * 1000 } } as const;
const limiters = { live: createRateLimiter(TRACE_LIMITS.live), sample: createRateLimiter(TRACE_LIMITS.sample) };
const MAX_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;

/** A refusal the reader did not cause carries a code, so the page can show it calmly rather than as an input error. */
function jsonError(status: number, error: string, headers?: HeadersInit, code?: RefusalCode | "rate_limited") {
  return Response.json(code ? { error, code } : { error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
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

function tooMany(limit: RateLimitResult): Response | null {
  if (limit.allowed) return null;
  return jsonError(
    429,
    `Too many traces from this address. Try again in ${minutes(limit.retryAfterSeconds)}.`,
    { "Retry-After": String(limit.retryAfterSeconds) },
    "rate_limited",
  );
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

  // An offline upload is matched against the examples' images before it can run, which costs CPU: it is counted
  // once, here, before matching. Everything else is counted only once it is known to run.
  const ip = clientIp(request.headers);
  const offlineUpload = parsed.request.kind === "upload" && !hasLiveKeys();
  if (offlineUpload) {
    const limited = tooMany(limiters.sample(ip));
    if (limited) return limited;
  }

  const plan = await planTrace(parsed.request, process.env, { signal: request.signal });
  // A request this deployment cannot run is answered plainly, before any stream, and costs nothing more.
  // "Not on this deployment" is an answer, not a failure: 200 with a JSON body, so the browser logs no error for it.
  if (plan.kind === "refused") return jsonError(plan.code === "not_found" ? 404 : 200, plan.reason, undefined, plan.code);

  if (!offlineUpload) {
    const limited = tooMany(limiters[plan.source](ip));
    if (limited) return limited;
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

