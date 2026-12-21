import { createHash } from "node:crypto";
import { AdapterCallError, type CallContext } from "../adapter.ts";
import { parseTimestamp } from "../dates.ts";
import type { ImageRef, SocialPost } from "../posts.ts";
import { NETUID, type CallRecord, type Platform, type ReceiptInput, type RowState, type SubnetName, type ViralPost } from "../schema.ts";
import { reasonFor, type TraceRun } from "./run.ts";
import type { TraceInput } from "./types.ts";

const X_STATUS = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i;
// The subreddit is optional: redd.it and gallery links reach core as /comments/<id>/.
const REDDIT_POST = /^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)/i;
// X launched in March 2006; URL lookups use the whole history as their window.
const X_EPOCH = "2006-03-21T00:00:00Z";

export interface IngestResult {
  viral: ViralPost;
  image: ImageRef | null;
  caption: string | null;
  /** The viral post's time (or now, when it has none): every window and the spread are measured from it. */
  reference: Date;
  /** Keys (`platform:id`, URL, upload hash) that identify the viral post itself among search results. */
  viralKeys: Set<string>;
}

/** The input as the receipt records it: an upload is kept as its hash, never its bytes. */
export function toReceiptInput(input: TraceInput): ReceiptInput {
  switch (input.kind) {
    case "x_url":
    case "reddit_url":
    case "image_url":
      return { kind: input.kind, url: input.url };
    case "image_upload":
      return {
        kind: "image_upload",
        sha256: createHash("sha256").update(input.bytes).digest("hex"),
        mime: input.mime,
        byte_length: input.bytes.byteLength,
        filename: input.filename ?? null,
      };
    case "text":
      return { kind: "text", text: input.text };
  }
}

function blankViral(
  platform: Platform,
  subnet: SubnetName,
  state: RowState,
  reason: string | null,
  url: string | null,
  call: CallRecord | null,
): ViralPost {
  return {
    platform,
    subnet,
    netuid: NETUID[subnet],
    call_id: call?.call_id ?? null,
    raw_response_url: call?.raw_response_url ?? null,
    related_call_ids: [],
    state,
    reason,
    url,
    author: null,
    posted_at: null,
    caption: null,
    media_url: null,
  };
}

function fromPost(post: SocialPost, related: string[]): ViralPost {
  return {
    platform: post.platform,
    subnet: post.subnet,
    netuid: NETUID[post.subnet],
    call_id: post.call_id,
    raw_response_url: post.raw_response_url,
    related_call_ids: related,
    state: "result",
    reason: null,
    url: post.url,
    author: post.author,
    posted_at: post.posted_at,
    caption: post.text,
    media_url: post.media[0]?.url ?? null,
  };
}

const keysOf = (post: SocialPost) => new Set([`${post.platform}:${post.id}`, post.url]);

/** The guarded download refused the address or scheme: the URL must not travel on to a vendor. */
function isRefusal(err: unknown): boolean {
  return err instanceof Error && /^refusing to fetch/.test(err.message);
}

/** Reads the viral post (or the pasted image or text) and emits the `viral_post` row. */
export async function runIngest(run: TraceRun, input: TraceInput): Promise<IngestResult> {
  run.rowStarted("viral_post", "Reading the post");
  const result = await run.runStep("ingest", (signal) => ingest(run, input, signal));
  run.rowDone("viral_post", result.viral);
  return result;
}

async function ingest(run: TraceRun, input: TraceInput, signal: AbortSignal): Promise<IngestResult> {
  const unread = (viral: ViralPost, url: string): IngestResult => ({
    viral,
    image: null,
    caption: null,
    reference: run.now(),
    viralKeys: new Set([url]),
  });
  const download = async (url: string, failure: (reason: string) => string): Promise<ImageRef> => {
    if (!run.fetchImage) return { url };
    try {
      return { url, ...(await run.fetchImage(url, signal)) };
    } catch (err) {
      const refused = isRefusal(err);
      run.note(refused ? `The image was not downloaded (${reasonFor(err)}), so it is not sent to Chutes and nothing is compared against it.` : failure(reasonFor(err)));
      return refused ? { url, withheld: true } : { url };
    }
  };
  const fromSocial = async (post: SocialPost, related: string[]): Promise<IngestResult> => {
    const media = post.media[0];
    return {
      viral: fromPost(post, related),
      image: media
        ? await download(media.url, (why) => `Could not download the post's image (${why}); the image URL is used instead.`)
        : null,
      caption: post.text,
      reference: post.posted_at ? new Date(post.posted_at) : run.now(),
      viralKeys: keysOf(post),
    };
  };
  const ctx = run.ctxFor(signal);

  switch (input.kind) {
    case "x_url": {
      if (!X_STATUS.test(input.url)) {
        const call = await run.recordLocal("local:parse-url", { url: input.url, error: "not an X post link" });
        return unread(blankViral("x", "local", "not_applicable", "This is not a link to an X post", input.url, call), input.url);
      }
      const read = await readXPost(run, ctx, input.url);
      if (read.post) return fromSocial(read.post, read.related.filter((id) => id !== read.post?.call_id));
      const last = run.calls.find((c) => c.call_id === read.related.at(-1)) ?? null;
      const state: RowState = last && last.outcome === "ok" ? "none_found" : "not_checked";
      return unread(
        { ...blankViral("x", last?.subnet ?? "desearch", state, read.failures.join("; "), input.url, last), related_call_ids: read.related },
        input.url,
      );
    }
    case "reddit_url": {
      const redditId = REDDIT_POST.exec(input.url)?.[1];
      if (!redditId) {
        const call = await run.recordLocal("local:parse-url", { url: input.url, error: "not a Reddit post link" });
        return unread(blankViral("reddit", "local", "not_applicable", "This is not a link to a Reddit post", input.url, call), input.url);
      }
      const { desearch } = run.adapters;
      if (!desearch) {
        const reason = "Desearch (SN22) is not configured, and it is the only source that reads a Reddit link";
        return unread(blankViral("reddit", "desearch", "not_checked", reason, input.url, null), input.url);
      }
      try {
        const { post } = await desearch.redditPost(ctx, { id: redditId, url: input.url });
        return fromSocial(post, []);
      } catch (err) {
        const call = err instanceof AdapterCallError ? err.call : null;
        return unread(blankViral("reddit", "desearch", "not_checked", reasonFor(err), input.url, call), input.url);
      }
    }
    case "image_upload": {
      const sha256 = createHash("sha256").update(input.bytes).digest("hex");
      const posted = parseTimestamp(input.posted_at);
      const call = await run.recordLocal("local:upload", {
        sha256,
        mime: input.mime,
        byte_length: input.bytes.byteLength,
        filename: input.filename ?? null,
        caption: input.caption ?? null,
      });
      return {
        viral: { ...blankViral("upload", "local", "result", null, null, call), posted_at: posted, caption: input.caption ?? null },
        image: { bytes: input.bytes, mime: input.mime, sha256 },
        caption: input.caption ?? null,
        reference: posted ? new Date(posted) : run.now(),
        viralKeys: new Set([sha256]),
      };
    }
    case "image_url": {
      const image = await download(input.url, (why) => `Could not download the image (${why}); the URL is passed on instead.`);
      const posted = parseTimestamp(input.posted_at);
      const call = await run.recordLocal("local:image-url", {
        url: input.url,
        sha256: image.sha256 ?? null,
        byte_length: image.bytes?.byteLength ?? null,
      });
      return {
        viral: {
          ...blankViral("web", "local", "result", null, input.url, call),
          posted_at: posted,
          caption: input.caption ?? null,
          media_url: input.url,
        },
        image,
        caption: input.caption ?? null,
        reference: posted ? new Date(posted) : run.now(),
        viralKeys: new Set([input.url]),
      };
    }
    case "text": {
      const posted = parseTimestamp(input.posted_at);
      const call = await run.recordLocal("local:text", { chars: input.text.length });
      return {
        viral: { ...blankViral("text", "local", "result", null, null, call), posted_at: posted, caption: input.text },
        image: null,
        caption: input.text,
        reference: posted ? new Date(posted) : run.now(),
        viralKeys: new Set(),
      };
    }
  }
}

/** Desearch first, then Data Universe's URL mode. Both are subnet calls; nothing else reads the post. */
async function readXPost(
  run: TraceRun,
  ctx: CallContext,
  url: string,
): Promise<{ post: SocialPost | undefined; related: string[]; failures: string[] }> {
  const { desearch, dataUniverse } = run.adapters;
  const failures: string[] = [];
  const related: string[] = [];
  let post: SocialPost | undefined;
  if (desearch) {
    try {
      const { posts, result } = await desearch.fetchUrls(ctx, [url]);
      related.push(result.call.call_id);
      post = posts[0];
      if (!post) failures.push("Desearch (SN22) could not read this post (deleted, private or not indexed)");
    } catch (err) {
      if (err instanceof AdapterCallError && err.call) related.push(err.call.call_id);
      failures.push(reasonFor(err));
    }
  } else failures.push("Desearch (SN22) is not configured");
  if (!post && dataUniverse) {
    try {
      const { posts, result } = await dataUniverse.xByUrl(ctx, url, { start_date: X_EPOCH, end_date: run.now().toISOString() });
      related.push(result.call.call_id);
      post = posts[0];
      if (post) run.note("Desearch could not read the post, so Data Universe (SN13) read it instead.");
      else failures.push("Data Universe (SN13) could not read this post either");
    } catch (err) {
      if (err instanceof AdapterCallError && err.call) related.push(err.call.call_id);
      failures.push(reasonFor(err));
    }
  }
  return { post, related, failures };
}
