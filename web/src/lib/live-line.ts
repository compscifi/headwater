import type { Receipt } from "@headwater/core";

import { copyRow, formatGap, formatWhen, platformName, subnetName, viralRow, type ListRow } from "./receipt-list";
import type { FixtureKind, SubnetRef, TraceEvent } from "./trace-events";

/**
 * The line as the stream draws it, before the receipt exists. Pure: the same events always give the same line.
 * The finished receipt replaces all of this on `done`; nothing here is a verdict of its own.
 */

/** What a `copy.*` row's `row_started` carries: the candidate being compared and the calls that found it, in the receipt's field names. */
export type Candidate = {
  platform: string;
  /** Core's subnet name ("desearch", "data_universe"); null from a server that does not send it. */
  subnet: string | null;
  call_id: string | null;
  related_call_ids: string[];
  author: string | null;
  posted_at: string;
  caption: string | null;
  media_url: string | null;
  url: string | null;
};

const asRecord = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Null when the event carries no candidate (an older server) or one without a usable date: that stop is not drawn until its result. */
export function parseCandidate(data: unknown): Candidate | null {
  const d = asRecord(data);
  if (!d || typeof d.platform !== "string" || typeof d.posted_at !== "string" || Number.isNaN(Date.parse(d.posted_at))) return null;
  return {
    platform: d.platform,
    subnet: strOrNull(d.subnet),
    call_id: strOrNull(d.call_id),
    related_call_ids: Array.isArray(d.related_call_ids) ? d.related_call_ids.filter((id): id is string => typeof id === "string") : [],
    author: strOrNull(d.author),
    posted_at: d.posted_at,
    caption: strOrNull(d.caption),
    media_url: strOrNull(d.media_url),
    url: strOrNull(d.url),
  };
}

/** A subnet call as the stream describes it: enough to label it and open its raw document before the receipt exists. */
export type LiveCall = {
  call_id: string;
  endpoint: string;
  netuid: number | null;
  mode: string | null;
  raw_response_url: string;
  request: { url: string; body?: unknown };
  subnet: SubnetRef;
  /** False when the stored call has no response (it timed out, or could not connect). */
  answered: boolean;
};

export type LineStatus = "checking" | "confirmed";

export type LineStop = { key: string; status: LineStatus; at: number; row: ListRow };

/** The provisional answer: the earliest copy our own image match has confirmed so far. */
export type Gauge = { key: string; at: number; gap: string | null; who: string | null; platform: string | null; when: string | null };

export type LiveLine = {
  receiptId: string | null;
  sample: boolean;
  /** How the offline answers were made, from `receipt_started`; empty for a live run or an older server. */
  fixtureKinds: FixtureKind[];
  /** The server's one line on why this trace runs, from `receipt_started`; null when it sent none. */
  note: string | null;
  traced: ListRow | null;
  tracedAt: number | null;
  /** False for an image with no post behind it: "The image you traced". */
  tracedIsPost: boolean;
  /** On the line, oldest first: copies being checked and copies confirmed. */
  stops: LineStop[];
  /** Compared and found not to be the same image, or never compared. */
  setAside: ListRow[];
  best: Gauge | null;
  checked: number;
  total: number;
  /** The most recent subnet call that came back. */
  lastCall: LiveCall | null;
  calls: LiveCall[];
  /** The searched windows as far as the stream has shown them, so raw links get the same labels as on the receipt. */
  windows: { label: string; start: string }[];
};

function liveCall(event: Extract<TraceEvent, { type: "call_recorded" }>): LiveCall | null {
  const raw = asRecord(event.raw);
  const request = asRecord(raw?.request);
  const url = strOrNull(request?.url);
  if (!raw || !request || !url) return null;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  return {
    call_id: event.callId,
    endpoint: `${typeof request.method === "string" ? request.method : "GET"} ${path}`,
    netuid: event.subnet.netuid,
    mode: strOrNull(raw.mode),
    raw_response_url: event.rawResponseUrl,
    request: { url, body: request.body },
    subnet: event.subnet,
    answered: asRecord(raw.response) !== null,
  };
}

/** The search's start date, from its query string (Desearch) or its body (Data Universe). */
function startOf(call: LiveCall): string | null {
  try {
    const start = new URL(call.request.url).searchParams.get("start_date");
    if (start) return start;
  } catch {
    // fall through to the body
  }
  return strOrNull(asRecord(call.request.body)?.start_date);
}

type CopyData = Receipt["copies"][number];
type ViralData = Receipt["viral_post"];

/** The finished copy row core sends on `row_result`; the fields the page reads are checked, the rest is core's schema. */
const isCopyData = (d: Record<string, unknown> | null): d is Record<string, unknown> & CopyData =>
  !!d && typeof d.copy_id === "string" && typeof d.state === "string" && asRecord(d.match) !== null;

const isViralData = (d: Record<string, unknown> | null): d is Record<string, unknown> & ViralData => !!d && typeof d.state === "string";

function candidateRow(key: string, c: Candidate): ListRow {
  return {
    key,
    title: "",
    platform: platformName(c.platform),
    source: c.call_id && c.subnet ? subnetName(c.subnet) : null,
    state: "not_checked",
    said: c.caption,
    who: c.author,
    when: formatWhen(c.posted_at),
    match: null,
    reason: null,
    details: [],
    callIds: c.call_id ? [...new Set([c.call_id, ...c.related_call_ids])] : [],
    isHeadwater: false,
    rejected: false,
    mediaUrl: c.media_url,
  };
}

export function foldLine(events: readonly TraceEvent[], now: number = Date.now()): LiveLine {
  let receiptId: string | null = null;
  let sample = false;
  let fixtureKinds: FixtureKind[] = [];
  let note: string | null = null;
  let traced: ListRow | null = null;
  let tracedAt: number | null = null;
  let tracedIsPost = true;
  const stops = new Map<string, LineStop>();
  const setAside: ListRow[] = [];
  const calls = new Map<string, LiveCall>();
  const windows: { label: string; start: string }[] = [];
  let lastCall: LiveCall | null = null;
  let checked = 0;
  const started = new Set<string>();

  for (const event of events) {
    switch (event.type) {
      case "receipt_started":
        receiptId = event.receiptId;
        sample = event.source === "sample";
        fixtureKinds = event.fixtureKinds ?? [];
        note = event.note ?? null;
        break;
      case "call_recorded": {
        const call = liveCall(event);
        if (call) {
          calls.set(call.call_id, call);
          lastCall = call;
        }
        break;
      }
      case "row_started": {
        if (!event.rowId.startsWith("copy.")) break;
        const key = event.rowId.slice("copy.".length);
        started.add(key);
        const c = parseCandidate("data" in event ? event.data : undefined);
        if (c) stops.set(key, { key, status: "checking", at: Date.parse(c.posted_at), row: candidateRow(key, c) });
        break;
      }
      case "row_result": {
        const data = asRecord(event.data);
        if (event.rowId === "viral_post" && isViralData(data)) {
          const row = viralRow(data);
          traced = row.callIds.length === 0 ? { ...row, source: null } : row;
          const t = Date.parse(strOrNull(data.posted_at) ?? "");
          tracedAt = Number.isNaN(t) ? null : t;
          tracedIsPost = typeof data.url === "string" || data.platform === "x" || data.platform === "reddit";
          break;
        }
        const win = /^trace\.[a-z_]+\.(\d+d)(?:\.\d+)?$/.exec(event.rowId);
        if (win && event.callIds?.[0]) {
          const call = calls.get(event.callIds[0]);
          const start = call ? startOf(call) : null;
          if (start && !windows.some((w) => w.label === win[1])) windows.push({ label: win[1], start });
          break;
        }
        if (!event.rowId.startsWith("copy.")) break;
        const key = event.rowId.slice("copy.".length);
        started.add(key);
        checked += 1;
        if (!isCopyData(data)) {
          stops.delete(key);
          break;
        }
        const row = copyRow(data, false);
        if (row.rejected) {
          stops.delete(key);
          setAside.push(row);
        } else {
          stops.set(key, { key, status: "confirmed", at: Date.parse(strOrNull(data.posted_at) ?? ""), row });
        }
        break;
      }
    }
  }

  const line = [...stops.values()].sort((a, b) => (Number.isNaN(a.at) ? 1 : Number.isNaN(b.at) ? -1 : a.at - b.at));
  const first = line.find((s) => s.status === "confirmed" && !Number.isNaN(s.at)) ?? null;
  const best: Gauge | null = first
    ? {
        key: first.key,
        at: first.at,
        gap: formatGap((tracedAt ?? now) - first.at),
        who: first.row.who,
        platform: first.row.platform,
        when: first.row.when,
      }
    : null;

  return {
    receiptId,
    sample,
    fixtureKinds,
    note,
    traced,
    tracedAt,
    tracedIsPost,
    stops: line,
    setAside,
    best,
    checked,
    total: started.size,
    lastCall,
    calls: [...calls.values()],
    windows,
  };
}
