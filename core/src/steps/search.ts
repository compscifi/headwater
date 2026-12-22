import { AdapterCallError, type CallContext } from "../adapter.ts";
import type { SearchWindow } from "../dates.ts";
import type { ImageRef, SocialPost, WebResult } from "../posts.ts";
import { NETUID, type Platform, type Receipt, type RowState, type Searched, type SubnetName } from "../schema.ts";
import { mapPool, reasonFor, SUBNET_LABEL, type TraceRun } from "./run.ts";

export interface SourceStats {
  subnet: SubnetName;
  platform: Platform;
  endpoint: string;
  /** Requests actually sent. */
  calls: number;
  failed: number;
  /** Planned requests never sent (step deadline, cancel, budget). */
  notSent: number;
  firstError: string | null;
  configured: boolean;
}

/** Per window: unique post ids found on each platform, and whether any call for that platform answered. */
export interface WindowCount {
  x: Set<string>;
  reddit: Set<string>;
  xOk: boolean;
  redditOk: boolean;
}

export interface SearchOutcome {
  stats: SourceStats[];
  windowCounts: WindowCount[];
  /** Every post found, in task order (window by window, newest first), so attribution is deterministic. */
  posts: SocialPost[];
  web: WebResult[];
  /** Unique query strings that left in at least one request, in task order. */
  queriesSent: string[];
  /** Queries Chutes wrote that no request carried, with the reason. */
  queriesUnsent: { query: string; reason: "per_window_limit" | "deadline" | "no_adapter" }[];
}

interface SearchTask {
  row: string;
  label: string;
  query: string;
  windowIndex: number | null;
  pool: "desearch" | "data_universe";
  run: (ctx: CallContext) => Promise<{ posts: SocialPost[]; web?: WebResult[]; callId: string }>;
  stat: SourceStats;
}

/**
 * The days a dated web search covers: from the oldest window's first day to the day before the traced post. The index
 * dates pages by day only, so the post's own day is left out rather than guessed at.
 */
export function indexWindow(windows: readonly SearchWindow[]): { start_date: string; end_date: string } | null {
  const oldest = windows.at(-1);
  const newest = windows[0];
  if (!oldest || !newest) return null;
  const start_date = oldest.start.slice(0, 10);
  const end_date = new Date(Date.parse(`${newest.end.slice(0, 10)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return start_date <= end_date ? { start_date, end_date } : null;
}

/**
 * The trace step: Desearch X and Data Universe X and Reddit for every window, plus Desearch web searches.
 * Emits one `trace.*` row per planned call, including the ones a deadline kept from being sent.
 */
export async function runSearch(
  run: TraceRun,
  plan: { windows: readonly SearchWindow[]; queryTerms: readonly string[][]; image: ImageRef | null },
): Promise<SearchOutcome> {
  const { desearch, dataUniverse } = run.adapters;
  const { limits } = run;
  const queryStrings = plan.queryTerms.map((q) => q.join(" "));

  const stats = new Map<string, SourceStats>();
  const stat = (subnet: SubnetName, platform: Platform, endpoint: string, configured: boolean) => {
    const key = `${subnet}|${platform}|${endpoint}`;
    let s = stats.get(key);
    if (!s) {
      s = { subnet, platform, endpoint, calls: 0, failed: 0, notSent: 0, firstError: null, configured };
      stats.set(key, s);
    }
    return s;
  };
  stat("desearch", "x", "GET /twitter", Boolean(desearch));
  stat("desearch", "web", "GET /web", Boolean(desearch));
  stat("desearch", "web", "POST /search", Boolean(desearch));
  stat("data_universe", "x", "POST OnDemandData (X)", Boolean(dataUniverse));
  stat("data_universe", "reddit", "POST OnDemandData (Reddit)", Boolean(dataUniverse));

  const windowCounts: WindowCount[] = plan.windows.map(() => ({ x: new Set(), reddit: new Set(), xOk: false, redditOk: false }));

  // Built window by window, newest first. This order is also the merge order.
  const tasks: SearchTask[] = [];
  const webTasks: SearchTask[] = [];
  if (plan.queryTerms.length > 0) {
    plan.windows.forEach((w, wi) => {
      if (desearch) {
        queryStrings.slice(0, limits.xQueriesPerWindow).forEach((q, qi) => {
          tasks.push({
            row: `trace.desearch_x.${w.label}.${qi}`,
            label: `X via Desearch, ${w.label} window: ${q}`,
            query: q,
            windowIndex: wi,
            pool: "desearch",
            stat: stat("desearch", "x", "GET /twitter", true),
            run: async (ctx) => {
              const { posts, result } = await desearch.searchX(ctx, {
                query: q,
                start_date: w.start,
                end_date: w.end,
                sort: "Top",
                is_image: Boolean(plan.image),
              });
              return { posts, callId: result.call.call_id };
            },
          });
        });
      }
      if (dataUniverse) {
        const keywords = plan.queryTerms[0]!;
        for (const source of ["X", "Reddit"] as const) {
          const platform: Platform = source === "X" ? "x" : "reddit";
          tasks.push({
            row: `trace.du_${platform}.${w.label}`,
            label: `${source} via Data Universe, ${w.label} window: ${keywords.join(" ")}`,
            query: keywords.join(" "),
            windowIndex: wi,
            pool: "data_universe",
            stat: stat("data_universe", platform, `POST OnDemandData (${source})`, true),
            run: async (ctx) => {
              const { posts, result } = await dataUniverse.onDemand(ctx, {
                source,
                keywords,
                start_date: w.start,
                end_date: w.end,
                limit: limits.duLimit,
              });
              return { posts, callId: result.call.call_id };
            },
          });
        }
      }
    });
    const dated = indexWindow(plan.windows);
    if (desearch && dated) {
      queryStrings.slice(0, limits.webIndexQueries).forEach((q, qi) => {
        webTasks.push({
          row: `trace.desearch_index.${qi}`,
          label: `Dated web pages via Desearch: ${q}`,
          query: q,
          windowIndex: null,
          pool: "desearch",
          stat: stat("desearch", "web", "POST /search", true),
          run: async (ctx) => {
            const { results, result } = await desearch.searchIndex(ctx, { query: q, ...dated });
            return { posts: [], web: results, callId: result.call.call_id };
          },
        });
      });
    }
    if (desearch) {
      queryStrings.slice(0, limits.webQueries).forEach((q, qi) => {
        webTasks.push({
          row: `trace.desearch_web.${qi}`,
          label: `Web via Desearch: ${q}`,
          query: q,
          windowIndex: null,
          pool: "desearch",
          stat: stat("desearch", "web", "GET /web", true),
          run: async (ctx) => {
            const { results, result } = await desearch.web(ctx, q);
            return { posts: [], web: results, callId: result.call.call_id };
          },
        });
      });
    }
  }
  const allTasks = [...tasks, ...webTasks];
  const sent: boolean[] = allTasks.map(() => false);
  const results: ({ posts: SocialPost[]; web: WebResult[] } | null)[] = allTasks.map(() => null);

  const runTask = async (task: SearchTask, index: number, ctx: CallContext) => {
    run.rowStarted(task.row, task.label);
    try {
      const { posts, web, callId } = await task.run(ctx);
      task.stat.calls += 1;
      sent[index] = true;
      results[index] = { posts, web: web ?? [] };
      if (task.windowIndex !== null) {
        const wc = windowCounts[task.windowIndex]!;
        for (const p of posts) (p.platform === "reddit" ? wc.reddit : wc.x).add(p.id);
        if (task.stat.platform === "reddit") wc.redditOk = true;
        else wc.xOk = true;
      }
      const count = web ? web.length : posts.length;
      run.rowResult(task.row, count > 0 ? "result" : "none_found", count > 0 ? null : "No matching posts in this window", [callId], { count });
    } catch (err) {
      const call = err instanceof AdapterCallError ? err.call : null;
      const reason = reasonFor(err);
      // No call record means no request left (deadline passed, budget spent): skipped work, not a failed call.
      if (call) {
        task.stat.calls += 1;
        task.stat.failed += 1;
        sent[index] = true;
      } else task.stat.notSent += 1;
      task.stat.firstError ??= reason;
      run.rowResult(task.row, "not_checked", reason, call ? [call.call_id] : []);
    }
  };

  // One pool per subnet, so slow Data Universe calls (about 30 s by design) never hold up Desearch.
  // Desearch runs the newest window first, then the web searches, then the older windows.
  const indexed = allTasks.map((task, index) => ({ task, index }));
  const desearchOrder = [
    ...indexed.filter(({ task }) => task.pool === "desearch" && task.windowIndex === 0),
    ...indexed.filter(({ task }) => task.windowIndex === null),
    ...indexed.filter(({ task }) => task.pool === "desearch" && task.windowIndex !== null && task.windowIndex > 0),
  ];
  const duOrder = indexed.filter(({ task }) => task.pool === "data_universe");
  await run.runStep("trace", async (signal) => {
    const ctx = run.ctxFor(signal);
    await Promise.all([
      mapPool(desearchOrder, limits.desearchConcurrency, ({ task, index }) => runTask(task, index, ctx)),
      mapPool(duOrder, limits.dataUniverseConcurrency, ({ task, index }) => runTask(task, index, ctx)),
    ]);
  });

  const outcome: SearchOutcome = {
    stats: [...stats.values()],
    windowCounts,
    posts: results.flatMap((r) => r?.posts ?? []),
    web: results.flatMap((r) => r?.web ?? []),
    queriesSent: [...new Set(allTasks.filter((_, i) => sent[i]).map((t) => t.query))],
    queriesUnsent: [],
  };
  const sentSet = new Set(outcome.queriesSent);
  for (const query of new Set(queryStrings)) {
    if (sentSet.has(query)) continue;
    const planned = allTasks.some((t) => t.query === query);
    outcome.queriesUnsent.push({ query, reason: planned ? "deadline" : desearch ? "per_window_limit" : "no_adapter" });
  }
  noteFallbacks(run, outcome);
  return outcome;
}

function noteFallbacks(run: TraceRun, outcome: SearchOutcome): void {
  const { desearch, dataUniverse } = run.adapters;
  const find = (subnet: SubnetName, platform: Platform) => outcome.stats.filter((s) => s.subnet === subnet && s.platform === platform);
  const answered = (s: SourceStats) => s.calls > s.failed;
  const tried = (s: SourceStats) => s.calls + s.notSent > 0;
  const desearchX = find("desearch", "x")[0]!;
  const duStats = [...find("data_universe", "x"), ...find("data_universe", "reddit")];
  if ((!desearch || (tried(desearchX) && !answered(desearchX))) && duStats.some(answered)) {
    run.note("Desearch (SN22) did not answer, so the trace used Data Universe (SN13) alone.");
  }
  if (dataUniverse && duStats.every((s) => tried(s) && !answered(s)) && answered(desearchX)) {
    run.note("Data Universe (SN13) did not answer, so the trace used Desearch (SN22) alone and Reddit was not searched.");
  }
}

/**
 * Pools search results into unique candidates, in task order. A post found by more than one call keeps the
 * first as its source and lists the other calls (`related`), e.g. found by both SN22 and SN13.
 */
export function mergeCandidates(
  posts: readonly SocialPost[],
  viralKeys: ReadonlySet<string>,
): { candidates: SocialPost[]; relatedOf: Map<SocialPost, string[]> } {
  const byKey = new Map<string, { post: SocialPost; related: string[] }>();
  const kept: { post: SocialPost; related: string[] }[] = [];
  for (const p of posts) {
    const key = `${p.platform}:${p.id}`;
    const existing = byKey.get(key) ?? byKey.get(p.url);
    if (existing) {
      if (p.call_id !== existing.post.call_id && !existing.related.includes(p.call_id)) existing.related.push(p.call_id);
      continue;
    }
    const entry = { post: p, related: [] as string[] };
    byKey.set(key, entry);
    byKey.set(p.url, entry);
    if (viralKeys.has(key) || viralKeys.has(p.url)) continue;
    kept.push(entry);
  }
  return { candidates: kept.map((c) => c.post), relatedOf: new Map(kept.map((c) => [c.post, c.related])) };
}

function sourceOutcome(s: SourceStats): { state: RowState; reason: string | null } {
  if (!s.configured) return { state: "not_applicable", reason: `${SUBNET_LABEL[s.subnet]} is not configured` };
  if (s.calls === 0 && s.notSent > 0) return { state: "not_checked", reason: s.firstError };
  if (s.calls === 0) return { state: "not_checked", reason: "No queries to send" };
  if (s.failed === s.calls) return { state: "not_checked", reason: s.firstError };
  return { state: "result", reason: null };
}

export function searchedSources(stats: readonly SourceStats[]): Searched["sources"] {
  return stats.map((s) => ({
    subnet: s.subnet,
    netuid: NETUID[s.subnet],
    platform: s.platform,
    endpoint: s.endpoint,
    calls: s.calls,
    failed_calls: s.failed,
    not_sent: s.notSent,
    ...sourceOutcome(s),
  }));
}

/** Web results are leads only (no media to compare), never copies. First ten unique links, the dated ones first. */
export function webLeads(web: readonly WebResult[]): Receipt["web_leads"] {
  const leads: Receipt["web_leads"] = [];
  const seen = new Set<string>();
  for (const r of [...web.filter((w) => w.published_date), ...web.filter((w) => !w.published_date)]) {
    if (seen.has(r.link) || leads.length >= 10) continue;
    seen.add(r.link);
    leads.push(r);
  }
  return leads;
}
