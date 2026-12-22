import { compareByTime, selectEarliestVerified, type SearchWindow } from "../dates.ts";
import {
  NOT_COVERED,
  RECEIPT_SCHEMA_VERSION,
  Receipt,
  type Amplifiers,
  type CallRecord,
  type Copy,
  type Describe,
  type Drift,
  type Headwater,
  type ReceiptInput,
  type TextCheck,
  type ViralPost,
} from "../schema.ts";
import { capitalize, plural, windowList, type TraceRun } from "./run.ts";
import { searchedSources, webLeads, type SearchOutcome, type WindowCount } from "./search.ts";
import { uncheckedSummary, type CandidateSelection, type VerifyOutcome } from "./verify.ts";

/** For an honest negative: which platforms were missing from which windows, or null when every one answered. */
function platformGaps(
  windows: readonly { label: string }[],
  counts: readonly WindowCount[],
  xConfigured: boolean,
  redditConfigured: boolean,
): string | null {
  const gaps: string[] = [];
  for (const [platform, configured, ok] of [
    ["X", xConfigured, (i: number) => counts[i]!.xOk],
    ["Reddit", redditConfigured, (i: number) => counts[i]!.redditOk],
  ] as const) {
    const missing = windows.filter((_, i) => !ok(i));
    if (!configured || missing.length === windows.length) gaps.push(`${platform} was not searched`);
    else if (missing.length > 0) gaps.push(`${platform} was not searched in ${windowList(missing)}`);
  }
  return gaps.length > 0 ? `${gaps.join("; ")}.` : null;
}

/**
 * The headwater: the earliest copy a confirming method verified. With none, it says "No earlier copy found
 * in the searched window" only when every window answered and every comparable candidate got a verdict;
 * otherwise it is not_checked and names exactly what was missing.
 */
export function composeHeadwater(
  run: TraceRun,
  h: {
    reference: Date;
    windows: readonly SearchWindow[];
    queryCount: number;
    search: SearchOutcome;
    selection: CandidateSelection;
    verify: VerifyOutcome;
  },
): { headwater: Headwater; earliest: Copy | null } {
  const { copies, unchecked, compared } = h.verify;
  const { toCompare } = h.selection;
  const overLimit = h.selection.overLimit.length;
  const earliest = selectEarliestVerified(
    copies.filter((c) => c.state === "result"),
    h.reference,
  );
  const failedWindows = h.windows.filter((_, i) => !h.search.windowCounts[i]!.xOk && !h.search.windowCounts[i]!.redditOk);
  const notCompared = unchecked.length + overLimit;

  if (earliest) {
    const missed = [...copies.filter((c) => c.state === "not_checked"), ...h.selection.overLimit];
    const uncheckedBefore = missed.filter((c) => compareByTime(c, earliest) < 0).length;
    const caveats = [
      uncheckedBefore > 0 ? `${plural(uncheckedBefore, "earlier candidate")} ${uncheckedBefore === 1 ? "was" : "were"} not compared` : null,
      failedWindows.length > 0 ? `${windowList(failedWindows)} could not be searched` : null,
    ].filter((c) => c !== null);
    if (caveats.length > 0) {
      run.note(`This is the earliest confirmed copy found, but ${caveats.join(" and ")}, so an earlier copy may exist.`);
    }
    return {
      earliest,
      headwater: {
        platform: earliest.platform,
        subnet: earliest.subnet,
        netuid: earliest.netuid,
        call_id: earliest.call_id,
        raw_response_url: earliest.raw_response_url,
        related_call_ids: earliest.related_call_ids,
        state: "result",
        reason: null,
        copy_id: earliest.copy_id,
        url: earliest.url,
        author: earliest.author,
        posted_at: earliest.posted_at,
        caption: earliest.caption,
        gap_ms: h.reference.getTime() - Date.parse(earliest.posted_at),
      },
    };
  }

  const empty = {
    platform: null,
    subnet: "local" as const,
    netuid: null,
    call_id: null,
    raw_response_url: null,
    related_call_ids: [],
    copy_id: null,
    url: null,
    author: null,
    posted_at: null,
    caption: null,
    gap_ms: null,
  };
  const searchedSomething = h.search.stats.some((s) => s.calls > s.failed);
  const problems: string[] = [];
  if (run.cancelled) problems.push("The trace was cancelled before it finished");
  else if (h.queryCount === 0) problems.push("Nothing could be searched: there were no queries");
  else if (!searchedSomething) problems.push("No search source answered, so nothing was searched");
  else if (failedWindows.length > 0) problems.push(`${capitalize(windowList(failedWindows))} failed on every source`);
  if (notCompared > 0) {
    problems.push(
      `${plural(notCompared, "earlier candidate")} ${notCompared === 1 ? "was" : "were"} not compared: ${uncheckedSummary(unchecked, compared, toCompare.length, overLimit, run.limits)}`,
    );
  }
  if (problems.length > 0) return { earliest: null, headwater: { ...empty, state: "not_checked", reason: problems.join(". ") } };

  const { desearch, dataUniverse } = run.adapters;
  const searchedWindow = `${h.windows[h.windows.length - 1]!.start.slice(0, 10)} to ${h.windows[0]!.end.slice(0, 10)}`;
  const gaps = platformGaps(h.windows, h.search.windowCounts, Boolean(desearch) || Boolean(dataUniverse), Boolean(dataUniverse));
  const { count, missing } = h.selection.uncomparable;
  const lacking = count > 0 ? `${plural(count, "earlier post")} had no ${missing} and could not be compared.` : null;
  const reason = [`No earlier copy found in the searched window (${searchedWindow}).`, gaps, lacking].filter((t) => t !== null).join(" ");
  return { earliest: null, headwater: { ...empty, state: "none_found", reason } };
}

const sumCost = (list: readonly CallRecord[]) => Math.round(list.reduce((sum, c) => sum + (c.cost_usd ?? 0), 0) * 1e6) / 1e6;

/** Mode, fixture badge and cost, all from the calls actually made. Fixture numbers never count as spend. */
function provenance(calls: readonly CallRecord[]): Pick<Receipt, "mode" | "fixture" | "fixture_kinds" | "cost"> {
  const subnetCalls = calls.filter((c) => c.mode !== "local");
  const modes = new Set(subnetCalls.map((c) => c.mode));
  const liveCalls = subnetCalls.filter((c) => c.mode === "live");
  let mode: Receipt["mode"] = "local";
  if (modes.size > 1) mode = "mixed";
  else if (modes.has("live")) mode = "live";
  else if (modes.has("fixture")) mode = "fixture";
  return {
    mode,
    fixture: modes.has("fixture"),
    fixture_kinds: [...new Set(subnetCalls.map((c) => c.fixture_kind).filter((k) => k !== null))].sort(),
    cost: {
      reported_usd: sumCost(liveCalls.filter((c) => c.cost_source === "x_desearch_cost_usd_header" || c.cost_source === "body_cost_usd")),
      estimated_usd: sumCost(liveCalls.filter((c) => c.cost_source === "estimate_from_list_price")),
      fixture_usd: sumCost(subnetCalls.filter((c) => c.cost_source === "fixture")),
      unpriced_calls: liveCalls.filter((c) => c.outcome === "ok" && c.cost_usd === null).length,
    },
  };
}

/** Assembles and validates the receipt. A schema failure here is a bug, so it throws. */
export function composeReceipt(
  run: TraceRun,
  r: {
    input: ReceiptInput;
    reference: Date;
    windows: readonly SearchWindow[];
    queries: string[];
    viral: ViralPost;
    describe: Describe;
    search: SearchOutcome;
    candidateCount: number;
    selection: CandidateSelection;
    verify: VerifyOutcome;
    headwater: Headwater;
    drift: Drift;
    textCheck: TextCheck;
    amplifiers: Amplifiers;
  },
): Receipt {
  if (run.cancelled) run.note("The trace was cancelled before it finished; work that did not run is marked not checked.");
  const { copies, compared, unchecked } = r.verify;
  return Receipt.parse({
    schema_version: RECEIPT_SCHEMA_VERSION,
    receipt_id: run.receiptId,
    created_at: run.createdAt.toISOString(),
    ...provenance(run.calls),
    reference_time: r.reference.toISOString(),
    input: r.input,
    viral_post: r.viral,
    describe: r.describe,
    copies,
    headwater: r.headwater,
    drift: r.drift,
    text_check: r.textCheck,
    amplifiers: r.amplifiers,
    web_leads: webLeads(r.search.web),
    searched: {
      sources: searchedSources(r.search.stats),
      windows: r.windows.map((w) => ({ label: w.label, start: w.start, end: w.end })),
      queries: r.queries,
      queries_sent: r.search.queriesSent,
      queries_unsent: r.search.queriesUnsent,
      not_covered: [...NOT_COVERED],
      candidates: {
        found: r.candidateCount,
        earlier_than_viral: r.selection.earlier.length,
        comparable: r.selection.comparable.length,
        compared,
        not_compared: unchecked.length + r.selection.overLimit.length,
        verified: copies.filter((c) => c.state === "result" && c.match.verified).length,
      },
    },
    notes: run.notes,
    calls: run.calls,
    timings: { total_ms: run.elapsedMs(), steps: run.steps },
  });
}
