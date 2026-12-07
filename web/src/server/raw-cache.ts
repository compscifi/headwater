import "server-only";

import { scrubSecretsDeep, type RawDocument, type RawStore } from "@headwater/core";

/**
 * Recent raw subnet documents, held in this instance's memory so `/api/raw/<receipt>/<call>` can serve them.
 *
 * Best effort by design: a serverless instance can be recycled, or a second instance can take the request,
 * and then the route answers 404. The trace stream therefore also carries every document, and the page
 * opens raw responses from that copy. This cache serves copy-pasted links and curl.
 */
export class RawCache {
  private readonly docs = new Map<string, { doc: RawDocument; expiresAt: number }>();

  constructor(
    private readonly maxDocs = 400,
    private readonly ttlMs = 30 * 60 * 1000,
  ) {}

  put(doc: RawDocument, now = Date.now()): void {
    const key = `${doc.receipt_id}/${doc.call_id}`;
    this.docs.delete(key);
    this.docs.set(key, { doc, expiresAt: now + this.ttlMs });
    for (const [oldKey, entry] of this.docs) {
      if (this.docs.size <= this.maxDocs && entry.expiresAt > now) break;
      this.docs.delete(oldKey);
    }
  }

  get(receiptId: string, callId: string, now = Date.now()): RawDocument | null {
    const entry = this.docs.get(`${receiptId}/${callId}`);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.docs.delete(`${receiptId}/${callId}`);
      return null;
    }
    return entry.doc;
  }
}

const GLOBAL_KEY = Symbol.for("headwater.rawCache");
type WithCache = typeof globalThis & { [GLOBAL_KEY]?: RawCache };

/** One cache per server instance, shared by the trace and raw routes (and across dev reloads). */
export function sharedRawCache(): RawCache {
  const g = globalThis as WithCache;
  return (g[GLOBAL_KEY] ??= new RawCache());
}

/** Core's RawStore over the shared cache, with the links the raw route serves. */
export class CacheRawStore implements RawStore {
  /** Everything stored during this trace, by call id, so the stream can carry it. */
  readonly docs = new Map<string, RawDocument>();

  constructor(private readonly cache: RawCache) {}

  async put(doc: RawDocument): Promise<{ url: string }> {
    this.docs.set(doc.call_id, doc);
    this.cache.put(doc);
    return { url: `/api/raw/${doc.receipt_id}/${doc.call_id}` };
  }

  async get(receiptId: string, callId: string): Promise<RawDocument | null> {
    return this.cache.get(receiptId, callId);
  }
}

/** Defence in depth: core redacts before storing; this removes any configured key value that slipped through. */
export function scrubForServing(doc: RawDocument, secrets: readonly string[]): RawDocument {
  return scrubSecretsDeep(doc, secrets.filter((s) => s.length > 0)) as RawDocument;
}
