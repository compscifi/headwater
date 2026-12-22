import { z } from "zod";
import { SubnetAdapter, type AdapterOptions, type CallContext, type HttpRequestSpec, type HttpResult } from "../adapter.ts";
import { parseTimestamp } from "../dates.ts";
import type { SocialPost } from "../posts.ts";
import { http2Fetch } from "./http2Fetch.ts";

/**
 * Data Universe, SN13, through Macrocosmos Constellation.
 * Request from https://docs.macrocosmos.ai/subnets/subnet-13-data-universe/readme/gravity.md
 * (OnDemandData); response proto from macrocosm-os/macrocosmos-ts sn13_validator.proto.
 * Item fields differ between the docs (content, media objects) and the subnet repo
 * (text, media strings), and Reddit items are only in the repo; both are accepted.
 */

export const DU_PRICE_PER_RECORD_USD = 0.15 / 1000;
export const DU_MAX_KEYWORDS = 5;
const DU_BASE_URL = "https://constellation.api.cloud.macrocosmos.ai";

/** Constellation's load balancer answers HTTP/1.1 with 464 "Incompatible protocol version", so live calls use HTTP/2. */
function withHttp2(options: AdapterOptions): AdapterOptions {
  const secure = (options.baseUrl ?? DU_BASE_URL).startsWith("https://");
  return options.mode === "live" && !options.fetchImpl && secure ? { ...options, fetchImpl: http2Fetch } : options;
}

const MediaItem = z.union([z.string(), z.looseObject({ url: z.string(), type: z.string().nullish() })]);
const Item = z.looseObject({
  uri: z.string().nullish(),
  url: z.string().nullish(),
  datetime: z.string().nullish(),
  createdAt: z.string().nullish(),
  source: z.string().nullish(),
  content: z.string().nullish(),
  text: z.string().nullish(),
  body: z.string().nullish(),
  title: z.string().nullish(),
  username: z.string().nullish(),
  communityName: z.string().nullish(),
  id: z.string().nullish(),
  media: z.array(MediaItem).nullish(),
  user: z
    .looseObject({ username: z.string().nullish(), followers_count: z.number().nullish() })
    .nullish(),
  tweet: z.looseObject({ id: z.string().nullish() }).nullish(),
});
type Item = z.infer<typeof Item>;

const OnDemandResponse = z.looseObject({
  status: z.string().nullish(),
  data: z.array(Item).nullish(),
  meta: z.unknown().optional(),
});

export interface OnDemandParams {
  source: "X" | "Reddit";
  /** Search terms (AND-ed). For Reddit the adapter prepends the subreddit, `r/all` by default. */
  keywords?: string[];
  usernames?: string[];
  start_date: string;
  end_date: string;
  limit: number;
  keyword_mode?: "all" | "any";
  subreddit?: string;
}

export class DataUniverseAdapter extends SubnetAdapter {
  readonly subnet = "data_universe" as const;
  readonly fixtureFolder = "data-universe";
  protected readonly defaultBaseUrl = DU_BASE_URL;

  constructor(options: AdapterOptions) {
    super(withHttp2(options));
  }

  protected authHeaders(apiKey: string): Record<string, string> {
    return { authorization: `Bearer ${apiKey}` };
  }

  protected override defaultTimeoutMs(): number {
    // Answers take 10 to 37 s (measured Dec 2026). Miners send nothing at all when a search matches nothing (their
    // `scrape_on_demand_job` skips empty results), so a call past this is almost always a miss, not a slow answer.
    return this.options.timeoutMs ?? 40_000;
  }

  protected override estimateCostUsd(_spec: HttpRequestSpec, body: unknown): number | null {
    const data = (body as { data?: unknown[] } | null)?.data;
    return Array.isArray(data) ? data.length * DU_PRICE_PER_RECORD_USD : null;
  }

  private toPost(item: Item, source: "X" | "Reddit", result: HttpResult): SocialPost | null {
    const url = item.uri ?? item.url;
    if (!url) return null;
    const text =
      source === "Reddit"
        ? [item.title, item.body ?? item.content ?? item.text].filter(Boolean).join("\n\n")
        : (item.content ?? item.text ?? "");
    const author = (item.user?.username ?? item.username ?? null)?.replace(/^@/, "") ?? null;
    const media = (item.media ?? []).map((m) =>
      typeof m === "string" ? { url: m, type: "photo" } : { url: m.url, type: m.type ?? "photo" },
    );
    return {
      platform: source === "X" ? "x" : "reddit",
      id: item.tweet?.id ?? item.id ?? url,
      url,
      author,
      author_followers: item.user?.followers_count ?? null,
      posted_at: parseTimestamp(item.datetime ?? item.createdAt),
      text,
      media,
      subnet: this.subnet,
      call_id: result.call.call_id,
      raw_response_url: result.call.raw_response_url ?? "",
    };
  }

  private async onDemandRaw(ctx: CallContext, body: Record<string, unknown>, source: "X" | "Reddit") {
    const result = await this.send(
      ctx,
      {
        endpoint: "POST /sn13.v1.Sn13Service/OnDemandData",
        budgetKey: "data_universe.on_demand",
        method: "POST",
        path: "sn13.v1.Sn13Service/OnDemandData",
        body,
        fixtureName: `on-demand-${source.toLowerCase()}`,
        fixtureParams: body,
      },
      OnDemandResponse,
    );
    const posts = (result.data.data ?? [])
      .map((item) => this.toPost(item, source, result))
      .filter((p): p is SocialPost => p !== null);
    return { posts, result };
  }

  /** Keyword search over an explicit window. Dates are always sent: the API defaults to the last 24 h. */
  async onDemand(ctx: CallContext, p: OnDemandParams): Promise<{ posts: SocialPost[]; result: HttpResult }> {
    const terms = p.keywords ?? [];
    const keywords = p.source === "Reddit" ? [p.subreddit ?? "r/all", ...terms] : terms;
    if (keywords.length > DU_MAX_KEYWORDS) {
      throw new Error(`Data Universe takes at most ${DU_MAX_KEYWORDS} keywords (Reddit counts the subreddit), got ${keywords.length}`);
    }
    if (p.limit < 1 || p.limit > 1000) throw new Error(`limit must be 1..1000, got ${p.limit}`);
    const body: Record<string, unknown> = {
      source: p.source,
      keywords,
      usernames: p.usernames ?? [],
      start_date: p.start_date,
      end_date: p.end_date,
      limit: p.limit,
      keyword_mode: p.keyword_mode ?? "all",
    };
    return this.onDemandRaw(ctx, body, p.source);
  }

  /** X URL mode: fetch one post by link. Used as the ingest fallback when Desearch is down. */
  async xByUrl(ctx: CallContext, url: string, window: { start_date: string; end_date: string }) {
    return this.onDemandRaw(ctx, { source: "X", url, ...window, limit: 1 }, "X");
  }
}
