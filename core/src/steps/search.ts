import { AdapterCallError, type CallContext } from "../adapter.ts";
import type { SearchWindow } from "../dates.ts";
import type { ImageRef, SocialPost, WebResult } from "../posts.ts";
import { broadTerms, xQueries } from "../queries.ts";
import { NETUID, type Platform, type Receipt, type RowState, type Searched, type SubnetName } from "../schema.ts";
import { mapPool, plural, reasonFor, SUBNET_LABEL, type TraceRun } from "./run.ts";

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
  /** Unique query strings that left in at least one request, in task order: Chutes' own, and the broad forms built from them. */
  queriesSent: string[];
  /** Queries Chutes wrote that no request carried, with the reason. */
  queriesUnsent: { query: string; reason: "per_window_limit" | "deadline" | "no_adapter" }[];
}

interface SearchTask {
  row: string;
  label: string;
  query: string;
  /** The windows the call covers, newest first; empty for a web search, which has none. */
  windowIndexes: number[];
  pool: "desearch" | "data_universe";
  run: (ctx: CallContext) => Promise<{ posts: SocialPost[]; web?: WebResult[]; callId: string }>;
  stat: SourceStats;
  /** The most posts the call can return: a full answer may have been cut short. */
  limit?: number;
}

/** Most posts re-read for their photos in one receipt (each is one unit of `GET /twitter/urls`). */
const MAX_PHOTO_READS = 40;

/** Data Universe searches the newer windows (up to 30 days by default) in one call and the older ones in another. */
function dataUniverseSpans(count: number): number[][] {
  const all = Array.from({ length: count }, (_, i) => i);
  const newer = Math.ceil(count / 2);
  return [all.slice(0, newer), all.slice(newer)].filter((span) => span.length > 0);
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
 * The trace step: Desearch X for every window, Data Universe X and Reddit over two wide spans of windows, and
 * Desearch web searches. Posts Desearch returned without their photos are then read again for them.
 * Emits one `trace.*` row per planned call, including the ones a deadline kept from being sent.
 */
export async function runSearch(
  run: TraceRun,
  plan: { windows: readonly SearchWindow[]; queryTerms: readonly string[][]; image: ImageRef | null },
): Promise<SearchOutcome> {
  const { desearch, dataUniverse } = run.adapters;
  const { limits } = run;
  const queryStrings = plan.queryTerms.map((q) => q.join(" "));
  const xStrings = xQueries(plan.queryTerms).slice(0, limits.xQueriesPerWindow);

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
      if (!desearch) return;
      xStrings.forEach((q, qi) => {
        tasks.push({
          row: `trace.desearch_x.${w.label}.${qi}`,
          label: `X via Desearch, ${w.label} window: ${q}`,
          query: q,
          windowIndexes: [wi],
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
    });
    if (dataUniverse) {
      const keywords = broadTerms(plan.queryTerms);
      for (const span of dataUniverseSpans(plan.windows.length)) {
        const oldest = plan.windows[span.at(-1)!]!;
        const newest = plan.windows[span[0]!]!;
        for (const source of ["X", "Reddit"] as const) {
          const platform: Platform = source === "X" ? "x" : "reddit";
          tasks.push({
            row: `trace.du_${platform}.${oldest.label}`,
            label: `${source} via Data Universe, back to ${oldest.label}: ${keywords.join(" ")}`,
            query: keywords.join(" "),
            windowIndexes: span,
            pool: "data_universe",
            stat: stat("data_universe", platform, `POST OnDemandData (${source})`, true),
            limit: limits.duLimit,
            run: async (ctx) => {
              const { posts, result } = await dataUniverse.onDemand(ctx, {
                source,
                keywords,
                start_date: oldest.start,
                end_date: newest.end,
                limit: limits.duLimit,
              });
              return { posts, callId: result.call.call_id };
            },
          });
        }
      }
    }
    const dated = indexWindow(plan.windows);
    if (desearch && dated) {
      queryStrings.slice(0, limits.webIndexQueries).forEach((q, qi) => {
        webTasks.push({
          row: `trace.desearch_index.${qi}`,
          label: `Dated web pages via Desearch: ${q}`,
          query: q,
          windowIndexes: [],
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
          windowIndexes: [],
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

  /**
   * Files a call's posts under the windows they fall in, and marks the windows it searched. Data Universe answers
   * newest first, so a full answer over several windows says nothing about those older than its oldest post.
   */
  const countByWindow = (task: SearchTask, posts: readonly SocialPost[]) => {
    const times = posts.map((p) => (p.posted_at ? Date.parse(p.posted_at) : Number.NaN));
    const full = task.windowIndexes.length > 1 && task.limit !== undefined && posts.length >= task.limit;
    const oldest = full ? Math.min(...times.filter((t) => !Number.isNaN(t))) : -Infinity;
    for (const wi of task.windowIndexes) {
      const w = plan.windows[wi]!;
      const wc = windowCounts[wi]!;
      const from = Date.parse(w.start);
      const to = Date.parse(w.end) + 1000;
      posts.forEach((p, i) => {
        const inside = task.windowIndexes.length === 1 || (times[i]! >= from && times[i]! < to);
        if (inside) (p.platform === "reddit" ? wc.reddit : wc.x).add(p.id);
      });
      if (to <= oldest) continue;
      if (task.stat.platform === "reddit") wc.redditOk = true;
      else wc.xOk = true;
    }
  };

  const runTask = async (task: SearchTask, index: number, ctx: CallContext) => {
    run.rowStarted(task.row, task.label);
    try {
      const { posts, web, callId } = await task.run(ctx);
      task.stat.calls += 1;
      sent[index] = true;
      results[index] = { posts: posts.map((p, rank) => ({ ...p, rank })), web: web ?? [] };
      countByWindow(task, posts);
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
    ...indexed.filter(({ task }) => task.pool === "desearch" && task.windowIndexes[0] === 0),
    ...indexed.filter(({ task }) => task.windowIndexes.length === 0),
    ...indexed.filter(({ task }) => task.pool === "desearch" && (task.windowIndexes[0] ?? 0) > 0),
  ];
  const duOrder = indexed.filter(({ task }) => task.pool === "data_universe");
  let withPhotos: SocialPost[] = [];
  await run.runStep("trace", async (signal) => {
    const ctx = run.ctxFor(signal);
    await Promise.all([
      mapPool(desearchOrder, limits.desearchConcurrency, ({ task, index }) => runTask(task, index, ctx)).then(async () => {
        if (plan.image) withPhotos = await readMissingPhotos(run, ctx, results.flatMap((r) => r?.posts ?? []));
      }),
      mapPool(duOrder, limits.dataUniverseConcurrency, ({ task, index }) => runTask(task, index, ctx)),
    ]);
  });

  const outcome: SearchOutcome = {
    stats: [...stats.values()],
    windowCounts,
    // The re-read copies come last, so a post keeps the search that found it as its source.
    posts: [...results.flatMap((r) => r?.posts ?? []), ...withPhotos],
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

/**
 * Desearch's image filter returns posts that have a photo, but some miners leave the photo out of the answer. Those
 * posts would be set aside as having nothing to compare, so they are read once more, all in one call, by link.
 */
async function readMissingPhotos(run: TraceRun, ctx: CallContext, posts: readonly SocialPost[]): Promise<SocialPost[]> {
  const { desearch } = run.adapters;
  const found = posts.filter((p) => p.platform === "x" && p.subnet === "desearch");
  const pictured = new Set(found.filter((p) => p.media.length > 0).map((p) => p.id));
  const urls = [...new Map(found.filter((p) => !pictured.has(p.id)).map((p) => [p.id, p.url])).values()].slice(0, MAX_PHOTO_READS);
  if (!desearch || urls.length === 0) return [];
  const row = "trace.desearch_photos";
  run.rowStarted(row, `Photos of ${plural(urls.length, "post")} returned without them, via Desearch`);
  try {
    const { posts: read, result } = await desearch.fetchUrls(ctx, urls);
    const withMedia = read.filter((p) => p.media.length > 0);
    run.rowResult(row, withMedia.length > 0 ? "result" : "none_found", withMedia.length > 0 ? null : "None of these posts has a photo", [result.call.call_id], {
      count: withMedia.length,
    });
    return withMedia;
  } catch (err) {
    run.rowResult(row, "not_checked", reasonFor(err), err instanceof AdapterCallError && err.call ? [err.call.call_id] : []);
    return [];
  }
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
 * first as its source and lists the other calls (`related`), e.g. found by both SN22 and SN13. If the first came
 * without its photos, it takes them from the first later one that has them.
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
      if (existing.post.media.length === 0 && p.media.length > 0) existing.post.media = p.media;
      existing.post.rank = Math.min(existing.post.rank ?? Infinity, p.rank ?? Infinity);
      if (p.call_id !== existing.post.call_id && !existing.related.includes(p.call_id)) existing.related.push(p.call_id);
      continue;
    }
    const entry = { post: { ...p }, related: [] as string[] };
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
