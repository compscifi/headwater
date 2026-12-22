import { formatWhen, subnetName } from "./receipt-list";
import { HIGHLIGHT_CAP_BYTES, highlightRaw, type Quoted, type RawView } from "./raw-fields";

/** The stored document behind one call, as the stream carries it (core's RawDocument, read defensively). */
type Doc = {
  call_id?: unknown;
  subnet?: unknown;
  netuid?: unknown;
  mode?: unknown;
  fixture_source?: unknown;
  recorded_at?: unknown;
  request?: { method?: unknown; url?: unknown; body?: unknown } | null;
  response?: { status?: unknown; headers?: Record<string, unknown> | null; body?: unknown } | null;
  error?: unknown;
};

/** The call as the receipt names it. */
export type SheetCall = {
  call_id: string;
  endpoint: string;
  netuid: number | null;
  mode?: string | null;
  platform?: string | null;
  fixture_kind?: "hand_written" | "recorded" | null;
};

export type SheetHeader = {
  /** `GET /twitter` */
  what: string;
  /** `X · SN22 Desearch · offline` */
  where: string;
  /** The request parameters, one `key = value` per entry; keys and tokens were redacted before storage. */
  asked: [string, string][];
  when: string;
  cost: string | null;
  call: string;
  status: string | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** What was asked: the query string, then a JSON body's top-level scalars. Long values are kept whole; the sheet wraps them. */
export function askedOf(doc: Doc | null): [string, string][] {
  const out: [string, string][] = [];
  const url = str(doc?.request?.url);
  if (url) {
    try {
      for (const [k, v] of new URL(url).searchParams) out.push([k, v]);
    } catch {
      // not a URL
    }
  }
  const body = doc?.request?.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      if (v === null || v === undefined) continue;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out.push([k, String(v)]);
      else if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" || typeof x === "number")) out.push([k, v.join(", ")]);
      else if (k === "messages" && Array.isArray(v)) out.push([k, `${v.length} message${v.length === 1 ? "" : "s"}`]);
    }
  }
  return out;
}

function header(headers: Record<string, unknown> | null | undefined, name: string): string | null {
  if (!headers) return null;
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name);
  return hit ? str(hit[1]) : null;
}

/** How an offline answer was made, by core's rule: a file whose source starts "recorded" is a recording; anything else was written by hand. */
export function offlineKind(call: Pick<SheetCall, "mode" | "fixture_kind">, raw: unknown): "hand_written" | "recorded" | null {
  const doc = raw && typeof raw === "object" ? (raw as Doc) : null;
  if (call.mode !== "fixture" && doc?.mode !== "fixture") return null;
  if (call.fixture_kind) return call.fixture_kind;
  // Stored as "<file>: <the file's own _fixture_source>".
  const source = str(doc?.fixture_source)?.replace(/^[^:]*:\s*/, "") ?? "";
  return /^recorded\b/i.test(source) ? "recorded" : "hand_written";
}

const OFFLINE_WHEN = {
  hand_written: "Written by hand from the API documentation; no subnet was called",
  recorded: "An earlier recording of a real call; no subnet was called this time",
} as const;

export function sheetHeader(call: SheetCall, raw: unknown): SheetHeader {
  const doc = raw && typeof raw === "object" ? (raw as Doc) : null;
  const offline = offlineKind(call, raw);
  const subnet = str(doc?.subnet);
  const name = (subnet && subnetName(subnet)) ?? (call.netuid !== null ? `SN${call.netuid}` : "Headwater");
  const where = [call.platform ?? null, name, offline ? "offline" : null].filter(Boolean).join(" · ");
  const recorded = formatWhen(str(doc?.recorded_at));
  const when = offline
    ? `${recorded ? `Offline, ${recorded}. ` : "Offline. "}${OFFLINE_WHEN[offline]}.`
    : recorded
      ? `Called ${recorded}`
      : "Time not recorded";
  // Desearch reports a call's cost in a header, except for POST /search, which puts it in the body.
  const inBody = (doc?.response?.body as { cost_usd?: unknown } | null | undefined)?.cost_usd;
  const usd = header(doc?.response?.headers, "x-desearch-cost-usd") ?? (typeof inBody === "number" ? String(inBody) : null);
  const cost = usd ? `$${usd}${offline === "hand_written" ? " · written by hand, nothing was charged" : offline === "recorded" ? " · as recorded, nothing was charged this time" : ""}` : null;
  const status = typeof doc?.response?.status === "number" ? `HTTP ${doc.response.status}` : str(doc?.error);
  return { what: call.endpoint, where, asked: askedOf(doc), when, cost, call: call.call_id, status };
}

export type SheetBody =
  | { kind: "lines"; view: RawView; firstMark: number | null }
  | { kind: "plain"; text: string }
  | { kind: "none"; reason: string };

/** The response body, laid out with the quoted lines found, or plain text past the size cap. */
export function sheetBody(raw: unknown, endpoint: string, quoted: Quoted): SheetBody {
  const doc = raw && typeof raw === "object" ? (raw as Doc) : null;
  if (!doc?.response) return { kind: "none", reason: str(doc?.error) ?? "No response was stored for this call." };
  const body = doc.response.body;
  const text = JSON.stringify(body, null, 2) ?? "null";
  if (text.length > HIGHLIGHT_CAP_BYTES) return { kind: "plain", text };
  const view = highlightRaw(body, endpoint, quoted);
  return { kind: "lines", view, firstMark: view.highlights[0]?.line ?? null };
}

/** `#raw=<call_id>` */
export const rawHash = (callId: string) => `#raw=${encodeURIComponent(callId)}`;

/** The call id in `#raw=<call_id>`, or null for any other hash (or a malformed one). */
export function callFromHash(hash: string): string | null {
  const m = /^#raw=([^&#]+)$/.exec(hash);
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[1]).trim();
    return id.length > 0 ? id : null;
  } catch {
    return null;
  }
}
