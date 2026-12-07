import { KEY_ENV } from "@headwater/core";

import { scrubForServing, sharedRawCache } from "@/server/raw-cache";

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Serves one stored raw subnet response (keys redacted). The cache is per server instance, so a link
 * can 404 after the instance is recycled; the trace stream carries the same documents for the page.
 */
export async function GET(_request: Request, context: { params: Promise<{ receiptId: string; callId: string }> }) {
  const { receiptId, callId } = await context.params;
  const doc = SAFE_ID.test(receiptId) && SAFE_ID.test(callId) ? sharedRawCache().get(receiptId, callId) : null;
  if (!doc) return Response.json({ error: "not found" }, { status: 404, headers: NO_STORE });
  const secrets = Object.values(KEY_ENV).flatMap((name) => (process.env[name] ? [process.env[name] as string] : []));
  return new Response(`${JSON.stringify(scrubForServing(doc, secrets), null, 2)}\n`, {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/json; charset=utf-8",
      "X-Robots-Tag": "noindex",
    },
  });
}
