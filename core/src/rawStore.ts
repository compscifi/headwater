import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Redaction } from "./redact.ts";
import type { RedactedRequest, SubnetName } from "./schema.ts";

/**
 * What gets persisted for every subnet call: the redacted request and the response as received.
 * The response body is changed only where it contained one of our API keys; every change made to
 * the document is listed in `redactions`.
 */
export interface RawDocument {
  call_id: string;
  receipt_id: string;
  subnet: SubnetName;
  netuid: number | null;
  mode: "live" | "fixture" | "local";
  fixture_source: string | null;
  recorded_at: string;
  request: RedactedRequest;
  response: {
    status: number | null;
    headers: Record<string, string>;
    body: unknown;
  } | null;
  error: string | null;
  redactions: Redaction[];
}

/**
 * Persists raw responses and returns the URL a receipt row links to.
 * A blob-store implementation (for Vercel) implements the same two methods.
 */
export interface RawStore {
  put(doc: RawDocument): Promise<{ url: string }>;
  get(receiptId: string, callId: string): Promise<RawDocument | null>;
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function assertSafeId(id: string): void {
  if (!SAFE_ID.test(id)) throw new Error(`unsafe id for raw store: ${id}`);
}

export interface FsRawStoreOptions {
  /** Directory that holds `<receipt_id>/<call_id>.json`. */
  dir: string;
  /**
   * Builds the public URL for a stored document. Defaults to a file:// URL; the web app
   * passes something like `(r, c) => \`/api/raw/${r}/${c}\``.
   */
  urlFor?: (receiptId: string, callId: string) => string;
}

export class FsRawStore implements RawStore {
  private readonly dir: string;
  private readonly urlFor: (receiptId: string, callId: string) => string;

  constructor(options: FsRawStoreOptions) {
    this.dir = path.resolve(options.dir);
    this.urlFor =
      options.urlFor ?? ((r, c) => pathToFileURL(path.join(this.dir, r, `${c}.json`)).toString());
  }

  async put(doc: RawDocument): Promise<{ url: string }> {
    assertSafeId(doc.receipt_id);
    assertSafeId(doc.call_id);
    const folder = path.join(this.dir, doc.receipt_id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, `${doc.call_id}.json`), `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    return { url: this.urlFor(doc.receipt_id, doc.call_id) };
  }

  async get(receiptId: string, callId: string): Promise<RawDocument | null> {
    assertSafeId(receiptId);
    assertSafeId(callId);
    try {
      const text = await readFile(path.join(this.dir, receiptId, `${callId}.json`), "utf8");
      return JSON.parse(text) as RawDocument;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }
}

/** In-memory store for tests and for callers that persist the receipt bundle themselves. */
export class MemoryRawStore implements RawStore {
  readonly docs = new Map<string, RawDocument>();
  private readonly prefix: string;

  constructor(prefix = "memory://raw") {
    this.prefix = prefix;
  }

  async put(doc: RawDocument): Promise<{ url: string }> {
    this.docs.set(`${doc.receipt_id}/${doc.call_id}`, structuredClone(doc));
    return { url: `${this.prefix}/${doc.receipt_id}/${doc.call_id}` };
  }

  async get(receiptId: string, callId: string): Promise<RawDocument | null> {
    return this.docs.get(`${receiptId}/${callId}`) ?? null;
  }
}
