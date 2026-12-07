import { encodeEvent } from "@/lib/sse";
import type { TraceEvent } from "@/lib/trace-events";
import {
  MAX_UPLOAD_BYTES,
  parseLink,
  parseUpload,
  SNIFF_BYTES,
  sniffImageType,
  traceJsonBody,
  type ParseResult,
} from "@/lib/trace-input";
import { clientIp, createRateLimiter } from "@/server/rate-limit";
import { produceTrace } from "@/server/trace-producer";

// Runs on the Node.js runtime (the default; an explicit `runtime` export is
// rejected when cacheComponents is on).
export const maxDuration = 60;

const limiter = createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
const MAX_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;

function jsonError(status: number, error: string, headers?: HeadersInit) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function readInput(request: Request): Promise<ParseResult> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return { ok: false, error: "No image was attached." };
    // The declared type is whatever the client says; the leading bytes decide.
    const header = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
    return parseUpload({ name: file.name, size: file.size, type: sniffImageType(header) ?? "" });
  }
  if (contentType.startsWith("application/json")) {
    const body = traceJsonBody.safeParse(await request.json());
    if (!body.success) return { ok: false, error: "Send a JSON body with a \"link\" field." };
    return parseLink(body.data.link);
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

  let parsed: ParseResult;
  try {
    parsed = await readInput(request);
  } catch {
    return jsonError(400, "The request body could not be read.");
  }
  if (!parsed.ok) return jsonError(400, parsed.error);

  // Only valid input counts: a typo costs nothing, a trace calls paid subnets.
  const limit = limiter(clientIp(request.headers));
  if (!limit.allowed) {
    return jsonError(
      429,
      `Too many traces from this address. Try again in ${minutes(limit.retryAfterSeconds)}.`,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  const input = parsed.input;
  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort());
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: TraceEvent) => {
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(encodeEvent(event)));
      };
      try {
        for await (const event of produceTrace(input, abort.signal)) send(event);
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

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
