import type { Receipt } from "@headwater/core";

/**
 * Events streamed by `POST /api/trace`. The canonical receipt schema lives in `core/`; this envelope
 * carries its progress, and the finished receipt, to the browser.
 */
export type SubnetRef = {
  name: string;
  /** Null for work Headwater does itself (hashing an upload, reading pasted text). */
  netuid: number | null;
};

/** `sample`: subnet answers replayed from hand-written fixtures. `live`: real subnet calls. */
export type TraceSource = "sample" | "live";

export type TraceEvent =
  | { type: "receipt_started"; receiptId: string; source: TraceSource; /** A chip-started run: the chip's display label, shown where the input link would be. */ inputLabel?: string }
  | { type: "row_started"; rowId: string; label: string; subnet?: SubnetRef; /** For a `copy.*` row: the candidate being compared. Validate with {@link parseCopyCandidate}. */ data?: unknown }
  | { type: "row_result"; rowId: string; summary: string; data?: unknown; callIds?: string[] }
  | {
      type: "call_recorded";
      callId: string;
      subnet: SubnetRef;
      platform?: string;
      rawResponseUrl: string;
      /** The stored raw document, redacted. Carried in the stream so a link works on any serverless instance. */
      raw?: unknown;
    }
  | { type: "done"; receipt?: Receipt }
  | { type: "error"; message: string }
  | { type: "unavailable"; reason: string };

/** The candidate a `copy.*` row is comparing, as core sends it (receipt field names). */
export type CopyCandidate = {
  platform: string;
  author: string | null;
  posted_at: string;
  caption: string;
  media_url: string | null;
  url: string;
};

const isStr = (v: unknown): v is string => typeof v === "string";
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

/** Runtime check for `row_started.data`; null when absent or malformed, so the UI can fall back to the label. */
export function parseCopyCandidate(data: unknown): CopyCandidate | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (!isStr(d.platform) || !isStrOrNull(d.author) || !isStr(d.posted_at) || !isStr(d.caption) || !isStrOrNull(d.media_url) || !isStr(d.url)) return null;
  return { platform: d.platform, author: d.author, posted_at: d.posted_at, caption: d.caption, media_url: d.media_url, url: d.url };
}

export type TraceEventType = TraceEvent["type"];

const EVENT_TYPES: ReadonlySet<string> = new Set<TraceEventType>([
  "receipt_started",
  "row_started",
  "row_result",
  "call_recorded",
  "done",
  "error",
  "unavailable",
]);

export function isTraceEvent(value: unknown): value is TraceEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    EVENT_TYPES.has(value.type)
  );
}

export function isTerminal(event: TraceEvent): boolean {
  return event.type === "done" || event.type === "error" || event.type === "unavailable";
}
