import type { Receipt } from "@headwater/core";

import type { SubnetRef, TraceEvent } from "./trace-events";

/**
 * Waiting, timeouts and early ends, from the events alone plus when each one arrived. The stream carries no times,
 * so the page stamps arrivals (`times[i]` is when `events[i]` came in, in the page's own clock). Every second shown
 * here is measured, or read from the stored call; none is estimated.
 */

/** A live call open longer than this is named, with its elapsed time. */
export const WAIT_NAMED_MS = 5_000;
/** Longer than this, the page says what came back is above and offers to stop. */
export const WAIT_LONG_MS = 20_000;

/** A subnet row that has started and has no result yet: a call still out. */
export type OpenCall = { rowId: string; subnet: SubnetRef; since: number };

/** "SN13 Data Universe" */
export const subnetLabel = (s: SubnetRef) => (s.netuid !== null ? `SN${s.netuid} ${s.name}` : s.name);
/** "SN13" */
const subnetShort = (s: SubnetRef) => (s.netuid !== null ? `SN${s.netuid}` : s.name);

/** Rows that wait on a subnet: the searches, the image read and the caption check. Copies are compared locally. */
const isSubnetRow = (e: Extract<TraceEvent, { type: "row_started" }>) => e.subnet !== undefined && e.subnet.netuid !== null;

/** The calls still out, oldest first. */
export function openCalls(events: readonly TraceEvent[], times: readonly number[]): OpenCall[] {
  const open = new Map<string, OpenCall>();
  events.forEach((e, i) => {
    if (e.type === "row_started" && isSubnetRow(e) && e.subnet) {
      const since = times[i];
      if (since !== undefined && Number.isFinite(since)) open.set(e.rowId, { rowId: e.rowId, subnet: e.subnet, since });
    } else if (e.type === "row_result") {
      open.delete(e.rowId);
    }
  });
  return [...open.values()].sort((a, b) => a.since - b.since);
}

export type Wait = { level: "named" | "long"; subnet: SubnetRef; ms: number };

/** The longest wait, once it is over 5 s. Null before that, and when nothing is out. */
export function currentWait(open: readonly OpenCall[], now: number): Wait | null {
  const first = open[0];
  if (!first) return null;
  const ms = now - first.since;
  if (ms <= WAIT_NAMED_MS) return null;
  return { level: ms > WAIT_LONG_MS ? "long" : "named", subnet: first.subnet, ms };
}

/** "Waiting on SN13 Data Universe · 7.2 s" */
export const waitLine = (w: Wait) => `Waiting on ${subnetLabel(w.subnet)} · ${(Math.floor(w.ms / 100) / 10).toFixed(1)} s`;

/** "Still waiting on SN13 Data Universe (21 s). What came back is above." */
export const longWaitLine = (w: Wait) => `Still waiting on ${subnetLabel(w.subnet)} (${Math.floor(w.ms / 1000)} s). What came back is above.`;

/** How long a timed-out call waited, from what core stored: "no answer within 40000 ms", or "stopped after 54012 ms: …". */
export function timeoutSeconds(error: string | null | undefined): number | null {
  const m = /^(?:no answer within|stopped after) (\d+) ms\b/.exec(error ?? "");
  return m ? Math.round(Number(m[1]) / 1000) : null;
}

/** One break on the line: a subnet that did not answer, and the calls that went unanswered. */
export type Break = { key: string; subnet: SubnetRef; seconds: number | null; callIds: string[] };

/** "No answer from SN13 in 40 s", or without a time where none was stored (an offline file that stands for a timeout). */
export const breakLine = (b: Break) =>
  `No answer from ${subnetShort(b.subnet)}${b.seconds !== null ? ` in ${b.seconds} s` : ""}${b.callIds.length > 1 ? ` · ${b.callIds.length} calls` : ""}`;

type TimedOut = { callId: string; subnet: SubnetRef; seconds: number | null };

/** One break per subnet and wait, in the order the first of its calls came back. */
function group(calls: readonly TimedOut[]): Break[] {
  const out: Break[] = [];
  for (const c of calls) {
    const key = `break:${c.subnet.netuid ?? c.subnet.name}:${c.seconds ?? "-"}`;
    const hit = out.find((b) => b.key === key);
    if (hit) hit.callIds.push(c.callId);
    else out.push({ key, subnet: c.subnet, seconds: c.seconds, callIds: [c.callId] });
  }
  return out;
}

const asRecord = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** A stored call that never got a response because it ran out of time. */
const timedOutError = (raw: unknown): string | null => {
  const doc = asRecord(raw);
  if (!doc || doc.response !== null || typeof doc.error !== "string") return null;
  return timeoutSeconds(doc.error) !== null || /\btimeout\b/.test(doc.error) ? doc.error : null;
};

/** Timed-out calls as the stream shows them, before the receipt exists. */
export function breaksFromEvents(events: readonly TraceEvent[]): Break[] {
  const calls: TimedOut[] = [];
  for (const e of events) {
    if (e.type !== "call_recorded") continue;
    const error = timedOutError(e.raw);
    if (error !== null) calls.push({ callId: e.callId, subnet: e.subnet, seconds: timeoutSeconds(error) });
  }
  return group(calls);
}

const SUBNET_NAMES: Record<string, string> = { desearch: "Desearch", data_universe: "Data Universe", chutes: "Chutes", its_ai: "It's AI" };

/** The same breaks from the finished receipt, so they stay put when the trace ends. */
export function breaksFromReceipt(receipt: Pick<Receipt, "calls">): Break[] {
  return group(
    receipt.calls
      .filter((c) => c.outcome === "timeout" && c.netuid !== null)
      .map((c) => ({ callId: c.call_id, subnet: { name: SUBNET_NAMES[c.subnet] ?? c.subnet, netuid: c.netuid }, seconds: timeoutSeconds(c.error) })),
  );
}

export type EndKind = "closed" | "stopped" | "failed";

/** How many subnet calls were made, and how many came back with a result (an answer or a stated failure). */
export function callCounts(events: readonly TraceEvent[]): { made: number; back: number } {
  const made = new Set<string>();
  const back = new Set<string>();
  for (const e of events) {
    if (e.type === "row_started" && isSubnetRow(e)) made.add(e.rowId);
    else if (e.type === "row_result" && made.has(e.rowId)) back.add(e.rowId);
  }
  return { made: made.size, back: back.size };
}

const LEAD: Record<EndKind, string> = {
  closed: "The connection closed",
  stopped: "You stopped the trace",
  failed: "The trace stopped",
};

/**
 * Where the line ends when the trace did not finish: "The connection closed at 14 s. 3 of 5 calls came back; they
 * are above." The seconds are wall time from the tap, so they are shown on a live run only.
 */
export function endLine(kind: EndKind, counts: { made: number; back: number }, elapsedMs: number | null): string {
  const at = elapsedMs !== null && Number.isFinite(elapsedMs) && elapsedMs >= 0 ? ` at ${Math.round(elapsedMs / 1000)} s` : "";
  const { made, back } = counts;
  let rest: string;
  if (made === 0) rest = "No subnet had been called yet.";
  else if (back === 0) rest = `None of the ${made === 1 ? "1 call" : `${made} calls`} had come back.`;
  else rest = `${back} of ${made} ${made === 1 ? "call" : "calls"} came back; ${back === 1 ? "it is" : "they are"} above.`;
  return `${LEAD[kind]}${at}. ${rest}`;
}
