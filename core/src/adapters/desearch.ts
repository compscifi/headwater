import { z } from "zod";
import { SubnetAdapter, type CallContext, type HttpRequestSpec, type HttpResult } from "../adapter.ts";
import { parseTimestamp } from "../dates.ts";
import type { SocialPost, WebResult } from "../posts.ts";

/**
 * Desearch, SN22. Shapes from https://api.desearch.ai/openapi.json (fetched 2026-12-06 15:45 PT);
 * see research/gate0-2026-12-06.md section 1. `POST /search` was checked with one live call on 2026-12-21.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** `POST /search` list price per result, used only when the response reports no `cost_usd`. */
const INDEX_PER_RESULT_USD = 0.3 / 1000;

const Media = z.looseObject({ media_url: z.string().nullish(), type: z.string().nullish() });
const User = z.looseObject({
  id: z.string().nullish(),
  username: z.string(),
  name: z.string().nullish(),
  followers_count: z.number().nullish(),
});
export const DesearchTweet = z.looseObject({
  id: z.string(),
  text: z.string(),
  created_at: z.string(),
  url: z.string().nullish(),
  user: User.nullish(),
  media: z.array(Media).nullish(),
});
export type DesearchTweet = z.infer<typeof DesearchTweet>;

const TweetList = z.array(DesearchTweet);
const UserPosts = z.looseObject({
  user: User.nullish(),
  tweets: z.array(DesearchTweet),
  next_cursor: z.string().nullish(),
});
const WebResponse = z.looseObject({
  data: z.array(z.looseObject({ title: z.string(), snippet: z.string(), link: z.string() })),
});
const IndexResponse = z.looseObject({
  results: z.array(
    z.looseObject({
      url: z.string(),
      title: z.string(),
      published_date: z.string().nullish(),
      highlights: z.array(z.string()).nullish(),
    }),
  ),
  cost_usd: z.number().nullish(),
  usage_count: z.number().nullish(),
});
const RedditPost = z.looseObject({
  id: z.string().nullish(),
  title: z.string().nullish(),
  text: z.string().nullish(),
  author: z.string().nullish(),
  subreddit: z.string().nullish(),
  url: z.string().nullish(),
  linkUrl: z.string().nullish(),
  createdAt: z.string().nullish(),
});

export interface XSearchParams {
  query: string;
  start_date: string;
  end_date: string;
  sort?: "Top" | "Latest";
  is_image?: boolean;
}

export interface IndexSearchParams {
  query: string;
  /** YYYY-MM-DD, inclusive. */
  start_date: string;
  /** YYYY-MM-DD, inclusive. */
  end_date: string;
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif)(\?|$)/i;

export class DesearchAdapter extends SubnetAdapter {
  readonly subnet = "desearch" as const;
  readonly fixtureFolder = "desearch";
  protected readonly defaultBaseUrl = "https://api.desearch.ai";

  protected authHeaders(apiKey: string): Record<string, string> {
    // Documented as `Authorization: <key>`, no Bearer prefix.
    return { authorization: apiKey };
  }

  protected override estimateCostUsd(spec: HttpRequestSpec, body: unknown): number | null {
    if (spec.budgetKey !== "desearch.web_index") return null;
    const units = (body as { usage_count?: unknown } | null)?.usage_count;
    return typeof units === "number" ? units * INDEX_PER_RESULT_USD : null;
  }

  private toPost(t: DesearchTweet, result: HttpResult): SocialPost {
    const username = t.user?.username ?? null;
    return {
      platform: "x",
      id: t.id,
      url: t.url ?? (username ? `https://x.com/${username}/status/${t.id}` : `https://x.com/i/status/${t.id}`),
      author: username,
      author_followers: t.user?.followers_count ?? null,
      posted_at: parseTimestamp(t.created_at),
      text: t.text,
      media: (t.media ?? [])
        .filter((m) => m.media_url)
        .map((m) => ({ url: m.media_url as string, type: m.type ?? "photo" })),
      subnet: this.subnet,
      call_id: result.call.call_id,
      raw_response_url: result.call.raw_response_url ?? "",
    };
  }

  /** GET /twitter: one page (up to 20 posts) inside an explicit, inclusive date window. */
  async searchX(ctx: CallContext, p: XSearchParams): Promise<{ posts: SocialPost[]; result: HttpResult<DesearchTweet[]> }> {
    const query = {
      query: p.query,
      start_date: p.start_date,
      end_date: p.end_date,
      sort: p.sort ?? "Top",
      ...(p.is_image ? { is_image: "true" } : {}),
    };
    const result = await this.send(
      ctx,
      {
        endpoint: "GET /twitter",
        budgetKey: "desearch.x_search",
        method: "GET",
        path: "twitter",
        query,
        fixtureName: "twitter",
        fixtureParams: query,
      },
      TweetList,
    );
    return { posts: result.data.map((t) => this.toPost(t, result)), result };
  }

  /** GET /twitter/urls: the post behind an X link (ingest). */
  async fetchUrls(ctx: CallContext, urls: string[]): Promise<{ posts: SocialPost[]; result: HttpResult<DesearchTweet[]> }> {
    const result = await this.send(
      ctx,
      {
        endpoint: "GET /twitter/urls",
        budgetKey: "desearch.urls",
        method: "GET",
        path: "twitter/urls",
        query: { urls },
        fixtureName: "twitter-urls",
        fixtureParams: { urls },
      },
      TweetList,
    );
    return { posts: result.data.map((t) => this.toPost(t, result)), result };
  }

  /** GET /twitter/user/posts: an account's latest posts (amplifier sample). */
  async userPosts(ctx: CallContext, username: string): Promise<{ posts: SocialPost[]; followers: number | null; result: HttpResult }> {
    const handle = username.replace(/^@/, "");
    const result = await this.send(
      ctx,
      {
        endpoint: "GET /twitter/user/posts",
        budgetKey: "desearch.user_posts",
        method: "GET",
        path: "twitter/user/posts",
        query: { username: handle },
        fixtureName: "twitter-user-posts",
        fixtureParams: { username: handle },
      },
      UserPosts,
    );
    return {
      posts: result.data.tweets.map((t) => this.toPost(t, result)),
      followers: result.data.user?.followers_count ?? null,
      result,
    };
  }

  /** GET /web: SERP results. No date filter and no media, so these are leads, never copies. */
  async web(ctx: CallContext, query: string): Promise<{ results: WebResult[]; result: HttpResult }> {
    const result = await this.send(
      ctx,
      {
        endpoint: "GET /web",
        budgetKey: "desearch.web",
        method: "GET",
        path: "web",
        query: { query },
        fixtureName: "web",
        fixtureParams: { query },
      },
      WebResponse,
    );
    return {
      results: result.data.data.map((r) => ({
        title: r.title,
        link: r.link,
        snippet: r.snippet,
        published_date: null,
        call_id: result.call.call_id,
        raw_response_url: result.call.raw_response_url ?? "",
      })),
      result,
    };
  }

  /**
   * POST /search: the web index, inside a publication-date window, which `GET /web` cannot take. A page carries the
   * index's own `published_date` and no media, so these are dated leads, never copies. The model-written summary and
   * the full page text are switched off.
   */
  async searchIndex(ctx: CallContext, p: IndexSearchParams): Promise<{ results: WebResult[]; result: HttpResult }> {
    if (!DAY.test(p.start_date) || !DAY.test(p.end_date)) {
      throw new Error(`index search dates must be YYYY-MM-DD, got ${p.start_date} to ${p.end_date}`);
    }
    const body = {
      query: p.query,
      count: 10,
      mode: "balanced",
      summary: false,
      page_text: false,
      highlights: true,
      start_date: p.start_date,
      end_date: p.end_date,
    };
    const result = await this.send(
      ctx,
      {
        endpoint: "POST /search",
        budgetKey: "desearch.web_index",
        method: "POST",
        path: "search",
        body,
        fixtureName: "web-index",
        fixtureParams: body,
      },
      IndexResponse,
    );
    // The window is checked here too: a page the index dates outside it, or not at all, keeps no date.
    const inWindow = (day: string | null | undefined): day is string => Boolean(day && DAY.test(day) && day >= p.start_date && day <= p.end_date);
    return {
      results: result.data.results.map((r) => ({
        title: r.title,
        link: r.url,
        snippet: r.highlights?.find((line) => line.trim())?.slice(0, 300) ?? "",
        published_date: inWindow(r.published_date) ? r.published_date : null,
        call_id: result.call.call_id,
        raw_response_url: result.call.raw_response_url ?? "",
      })),
      result,
    };
  }

  /**
   * GET /desearch/reddit/post/{id}: ingest a Reddit link through SN22 rather than scraping Reddit.
   * The path takes the bare post id (the spec also allows `t3_<id>` or a full URL, but an encoded URL
   * in a path segment is fragile behind routers that decode `%2F`).
   */
  async redditPost(ctx: CallContext, ref: { id: string; url: string }): Promise<{ post: SocialPost; result: HttpResult }> {
    const id = ref.id.replace(/^t3_/i, "");
    if (!/^[a-z0-9]+$/i.test(id)) throw new Error(`not a Reddit post id: ${ref.id}`);
    const result = await this.send(
      ctx,
      {
        endpoint: "GET /desearch/reddit/post/{id}",
        budgetKey: "desearch.reddit_post",
        method: "GET",
        path: `desearch/reddit/post/${id}`,
        fixtureName: "reddit-post",
        fixtureParams: { id },
      },
      RedditPost,
    );
    const r = result.data;
    const text = [r.title, r.text].filter(Boolean).join("\n\n");
    const media = r.linkUrl && IMAGE_EXT.test(r.linkUrl) ? [{ url: r.linkUrl, type: "photo" }] : [];
    return {
      post: {
        platform: "reddit",
        id: r.id ?? id,
        url: r.url ?? ref.url,
        author: r.author ?? null,
        author_followers: null,
        posted_at: parseTimestamp(r.createdAt),
        text,
        media,
        subnet: this.subnet,
        call_id: result.call.call_id,
        raw_response_url: result.call.raw_response_url ?? "",
      },
      result,
    };
  }
}
