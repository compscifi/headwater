import { z } from "zod";
import { SubnetAdapter, type CallContext, type HttpResult } from "../adapter.ts";
import { parseTimestamp } from "../dates.ts";
import type { SocialPost, WebResult } from "../posts.ts";

/**
 * Desearch, SN22. Shapes from https://api.desearch.ai/openapi.json (fetched 2026-12-06 15:45 PT);
 * see research/gate0-2026-12-06.md section 1.
 */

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

const IMAGE_EXT = /\.(jpe?g|png|webp|gif)(\?|$)/i;

export class DesearchAdapter extends SubnetAdapter {
  readonly subnet = "desearch" as const;
  readonly fixtureFolder = "desearch";
  protected readonly defaultBaseUrl = "https://api.desearch.ai";

  protected authHeaders(apiKey: string): Record<string, string> {
    // Documented as `Authorization: <key>`, no Bearer prefix.
    return { authorization: apiKey };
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
