import "server-only";

import {
  createAdapters,
  fixtureFetchImage,
  KEY_ENV,
  traceReceipt,
  type CallRecord,
  type Receipt,
  type TraceEvent as CoreEvent,
  type TraceAdapters,
  type TraceOptions,
  type VerifyMatch,
} from "@headwater/core";

import type { SubnetRef, TraceEvent } from "@/lib/trace-events";

import { scenarioFixtureKinds } from "./fixture-kinds";
import { fixtureDir } from "./paths";
import type { TracePlan } from "./plan";
import { poolVerifyMatch } from "./matcher";
import { CacheRawStore, scrubForServing, sharedRawCache, type RawCache } from "./raw-cache";

/** The route allows 60 s; the trace stops itself a little earlier and says which rows it did not finish. */
export const TRACE_DEADLINE_MS = 55_000;

/**
 * Data Universe (SN13) can leave calls hanging for its whole 40 s timeout, which would use up the deadline above before
 * any copy is compared. A live search stops here instead, and the receipt names the calls that did not answer.
 */
export const LIVE_SEARCH_MS = 28_000;

export interface EngineDeps {
  env?: Record<string, string | undefined>;
  rawCache?: RawCache;
  /** Replaces the matcher worker pool. Tests only. */
  verifyMatch?: VerifyMatch;
  deadlineMs?: number;
  /** Replaces the subnet adapters for a live plan. Tests only. */
  adapters?: TraceAdapters;
}

const SUBNET_NAME: Record<CallRecord["subnet"], string> = {
  desearch: "Desearch",
  data_universe: "Data Universe",
  chutes: "Chutes",
  its_ai: "It's AI",
  local: "Headwater (local)",
};

function subnetRef(call: Pick<CallRecord, "subnet" | "netuid">): SubnetRef {
  return { name: SUBNET_NAME[call.subnet], netuid: call.netuid };
}

/** Which subnet a row waits on, from its id. Copy rows are compared by the local matcher, so they have none. */
function rowSubnet(rowId: string): SubnetRef | undefined {
  if (rowId === "describe" || rowId === "drift") return { name: SUBNET_NAME.chutes, netuid: 64 };
  if (rowId.startsWith("trace.desearch")) return { name: SUBNET_NAME.desearch, netuid: 22 };
  if (rowId.startsWith("trace.du")) return { name: SUBNET_NAME.data_universe, netuid: 13 };
  if (rowId === "text_check") return { name: SUBNET_NAME.its_ai, netuid: 32 };
  return undefined;
}

function redactViralRow(data: unknown): unknown {
  const row = data as { state?: string } | null;
  return row && typeof row === "object" && row.state !== "result" ? { ...row, url: null } : data;
}

/**
 * A viral row that no subnet returned shows no link. The receipt itself is core's, unchanged: a chip's link is
 * sent to the subnets, so it stays in the receipt's call records and raw calls.
 */
export function nullUnreturnedViralUrl(receipt: Receipt): Receipt {
  return receipt.viral_post.state === "result" ? receipt : { ...receipt, viral_post: { ...receipt.viral_post, url: null } };
}

function summarize(event: Extract<CoreEvent, { type: "row_result" }>): string {
  if (event.reason) return event.reason;
  const match = (event.data as { match?: { verified?: boolean; method?: string } } | undefined)?.match;
  if (event.row.startsWith("copy.") && match) return match.verified ? "Same image" : "Not the same image";
  return event.state === "result" ? "Done" : event.state.replace(/_/g, " ");
}

/** An async queue so core's callbacks can be consumed as a generator. */
function channel<T>() {
  const items: T[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    push(item: T) {
      items.push(item);
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    async *drain(): AsyncGenerator<T> {
      for (;;) {
        const next = items.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (closed) return;
        await new Promise<void>((resolve) => (wake = resolve));
        wake = null;
      }
    },
  };
}

/**
 * Runs the real pipeline for one plan and yields the browser-facing events.
 *
 * - Offline plan: fixture adapters read hand-written subnet responses for the scenario; the images are real
 *   public-domain files and the matcher runs for real on them.
 * - Live plan: live adapters (keys from the environment) and core's guarded image download, with no override.
 * The raw documents of every call are kept in this instance's cache and also streamed with their call.
 */
export async function* produceTrace(
  plan: Extract<TracePlan, { kind: "run" }>,
  signal: AbortSignal,
  deps: EngineDeps = {},
): AsyncGenerator<TraceEvent> {
  const env = deps.env ?? process.env;
  const store = new CacheRawStore(deps.rawCache ?? sharedRawCache());
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(deps.deadlineMs ?? TRACE_DEADLINE_MS)]);
  const out = channel<TraceEvent>();
  const fixtureKinds = plan.source === "sample" && plan.scenario ? await scenarioFixtureKinds(fixtureDir(), plan.scenario) : undefined;
  // A plan may say why this trace is the one that runs (an uploaded picture that matched an example's image).
  const note = "note" in plan && typeof plan.note === "string" && plan.note.length > 0 ? plan.note : undefined;
  const secrets = Object.values(KEY_ENV).flatMap((name) => (env[name] ? [env[name] as string] : []));

  const onEvent = (event: CoreEvent) => {
    switch (event.type) {
      case "receipt_started":
        out.push({
          type: "receipt_started",
          receiptId: event.receipt_id,
          source: plan.source,
          ...(plan.inputLabel ? { inputLabel: plan.inputLabel } : {}),
          ...(fixtureKinds ? { fixtureKinds } : {}),
          ...(note ? { note } : {}),
        });
        break;
      case "row_started":
        out.push({ type: "row_started", rowId: event.row, label: event.label, subnet: rowSubnet(event.row), ...(event.data === undefined ? {} : { data: event.data }) });
        break;
      case "row_result":
        out.push({
          type: "row_result",
          rowId: event.row,
          summary: summarize(event),
          data: plan.inputLabel && event.row === "viral_post" ? redactViralRow(event.data) : event.data,
          callIds: event.call_ids,
        });
        break;
      case "call_recorded": {
        const doc = store.docs.get(event.call.call_id);
        out.push({
          type: "call_recorded",
          callId: event.call.call_id,
          subnet: subnetRef(event.call),
          rawResponseUrl: event.call.raw_response_url ?? "",
          raw: doc ? scrubForServing(doc, secrets) : undefined,
        });
        break;
      }
      case "done":
        out.push({ type: "done", receipt: plan.inputLabel ? nullUnreturnedViralUrl(event.receipt) : event.receipt });
        break;
      case "note":
        break;
    }
  };

  const run = (async () => {
    const input = await plan.input();
    const options: TraceOptions = {
      adapters:
        plan.source === "sample"
          ? createAdapters({ mode: "fixture", scenario: plan.scenario, fixtureDir: fixtureDir() })
          : (deps.adapters ?? createAdapters({ mode: "live", env })),
      verifyMatch: deps.verifyMatch ?? poolVerifyMatch(),
      rawStore: store,
      onEvent,
      signal: deadline,
    };
    // Live runs keep core's default guarded download. Only a sample run maps its invented URLs to bundled files.
    if (plan.source === "sample") options.fetchImage = fixtureFetchImage(fixtureDir());
    else options.stepTimeoutsMs = { trace: LIVE_SEARCH_MS };
    await traceReceipt(input, options);
  })()
    .catch((err: unknown) => {
      console.error("trace failed", err instanceof Error ? err.message : err);
      out.push({ type: "error", message: "The trace stopped unexpectedly." });
    })
    .finally(() => out.close());

  yield* out.drain();
  await run;
}
