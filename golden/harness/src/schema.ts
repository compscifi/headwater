import { z } from "zod";

/** Platforms Headwater searches (via Desearch SN22 and Data Universe SN13). */
export const COVERED_PLATFORMS = ["x", "reddit", "web"] as const;

/**
 * The first day each searched platform could hold a post (X launched 2006-03-21, Reddit 2005-06-23, the web 1991-08-06).
 * A scored target on one of them cannot be earlier: no copy could be dated then, so the case could never be hit.
 */
export const PLATFORM_EPOCH: Record<"x" | "reddit" | "web", string> = { x: "2006-03-21", reddit: "2005-06-23", web: "1991-08-06" };

/** The capture time in a web.archive.org URL as a UTC datetime, or null for any other URL. */
export function waybackStamp(url: string): string | null {
  const m = /^https:\/\/web\.archive\.org\/web\/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:[a-z_]{2,3})?\//.exec(url);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

export const Platform = z.enum([
  "x",
  "reddit",
  "web",
  "youtube",
  "facebook",
  "instagram",
  "threads",
  "tiktok",
  "truth_social",
  "telegram",
  "unknown",
]);
export type Platform = z.infer<typeof Platform>;

const HttpsUrl = z.url({ protocol: /^https$/, error: "must be an https URL" });

/** Month precision (YYYY-MM), day (YYYY-MM-DD) or UTC datetime (YYYY-MM-DDTHH:MM:SSZ). */
const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}(-\d{2}(T\d{2}:\d{2}:\d{2}Z)?)?$/, "ISO month, date or UTC datetime");

/** Day or UTC datetime; scoring needs at least day precision. */
const FullIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z)?$/, "ISO date or UTC datetime");

const DateSource = z.enum([
  "x_snowflake_id",
  "factcheck_text",
  "news_report",
  "commons_api",
  "exif_via_commons_api",
]);

const MAX_QUOTE_WORDS = 25;
export const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

export const FactCheck = z.object({
  outlet: z.string().min(1),
  url: HttpsUrl,
  title: z.string().min(1),
  published: IsoDate,
  fetched_at_pt: z.string().min(1),
  http_status: z.literal(200),
});

/** Whether a post could still be opened when someone last looked. Recorded by a person or script, never by the pipeline. */
export const Liveness = z.object({
  checked_at_pt: z.string().min(1),
  method: z.enum(["x_oembed", "reddit_json", "http_get"]),
  status: z.enum(["live", "gone", "unknown"]),
});
export type Liveness = z.infer<typeof Liveness>;

export const Post = z.object({
  platform: Platform,
  url: HttpsUrl.nullable(),
  url_status: z
    .enum(["cited_in_factcheck", "cited_deleted", "archived_only", "not_public"])
    .nullable(),
  date: IsoDate.nullable(),
  date_source: DateSource.nullable(),
  caption_excerpt: z.string().nullable(),
  liveness: Liveness.optional(),
});

export const EarliestCopy = Post.extend({
  said_it_was: z.string().nullable(),
});

export const Quote = z.object({
  outlet: z.string().min(1),
  url: HttpsUrl,
  quote: z
    .string()
    .min(1)
    .refine((q) => wordCount(q) <= MAX_QUOTE_WORDS, {
      message: `quote must be at most ${MAX_QUOTE_WORDS} words`,
    }),
  establishes: z.string().min(1),
});

/**
 * Something in a case that must never appear as static copy on a public page,
 * chip, reel, screenshot or OG image. A live receipt may still show a handle a
 * subnet returned; pre-written copy may not.
 */
export const PublicationLimit = z.object({
  kind: z.enum(["private_handle", "private_creator", "visual"]),
  value: z.string().min(1),
  keep_private: z.literal(true),
  reason: z.string().min(1),
});
export type PublicationLimit = z.infer<typeof PublicationLimit>;

/** UTC datetime, as the Commons API gives an upload time. */
const UtcDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "UTC datetime");

export const TraceInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("post_url"), url: HttpsUrl }),
  z.object({
    kind: z.literal("image_url"),
    url: HttpsUrl,
    /**
     * When the image was posted, passed to core as the input's `posted_at` so copies are compared against
     * the upload rather than the run time. Negative proxies only, equal to `scoring.input_date`: it is what
     * the person who posted the photo knows, not the answer the harness scores.
     */
    posted_at: UtcDateTime.optional(),
  }),
  z.object({ kind: z.literal("text"), text: z.string().min(1) }),
]);
export type TraceInput = z.infer<typeof TraceInput>;

export const Category = z.enum([
  "ai_label_lost",
  "ai_presented_as_real",
  "recycled_old_photo",
  "caption_drift",
  "negative_proxy",
]);
export type Category = z.infer<typeof Category>;

/**
 * What the harness scores against. `target_date` is the earliest known copy on a
 * platform Headwater searches (X, Reddit, web). `kind` says how firm that date is:
 * - exact: the fact check dates the earliest covered copy.
 * - upper_bound: the true earliest covered copy is on or before this date.
 * - event_date: the photo was taken or the event happened then; first upload came later.
 * - nothing_earlier: the correct receipt finds no copy older than the input. When the
 *   known origin is on a platform Headwater does not search, `target_date` is that
 *   origin, and a verified covered copy between it and the input scores `review`.
 * - origin_unknown: fact checks do not establish an origin; recorded, never scored.
 * `input_date` is when the trace input itself was posted.
 */
export const ScoringKind = z.enum(["exact", "upper_bound", "event_date", "nothing_earlier", "origin_unknown"]);
export type ScoringKind = z.infer<typeof ScoringKind>;

export const Scoring = z.object({
  target_platform: Platform,
  target_date: FullIsoDate,
  kind: ScoringKind,
  input_date: FullIsoDate,
  note: z.string().min(1),
  /**
   * Copies older than the known earliest that a human has checked and accepted.
   * Until a URL is listed here, finding it scores `review`, not `hit`.
   */
  confirmed_older_copies: z.array(HttpsUrl),
  /**
   * Where `target_date` comes from when no post gives it, for example the Wayback capture a fact check links.
   * `verify-sources` checks that the fact-check page carries this URL and, for web.archive.org, that its
   * 14-digit timestamp is `target_date`.
   */
  target_source_url: HttpsUrl.optional(),
  /**
   * URLs a human reviewed and found NOT to be the same image, or not an earlier copy. A receipt whose
   * verified headwater is listed here scores `false_match`, a false positive. Absent means none so far.
   */
  rejected_copies: z.array(HttpsUrl).optional(),
});
export type Scoring = z.infer<typeof Scoring>;

export const GoldenCase = z.object({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "kebab-case id"),
  title: z.string().min(1),
  category: Category,
  tags: z.array(z.string().min(1)),
  factcheck_urls: z.array(FactCheck),
  viral_post: Post.nullable(),
  expected_earliest: EarliestCopy,
  earliest_on_covered_platforms: EarliestCopy.nullable(),
  media: z.object({
    type: z.enum(["image", "video"]),
    description: z.string().min(1),
    transformations: z.array(z.string()),
    reference_urls: z.array(HttpsUrl),
  }),
  trace_input: TraceInput,
  scoring: Scoring,
  search_hints: z.array(z.string().min(1)).min(1),
  subnet_depth_note: z.string().min(1),
  difficulty: z.enum(["easy", "medium", "hard"]),
  difficulty_notes: z.string().min(1),
  verified_by: z.array(Quote),
  unverified_fields: z.array(z.string()),
  publication_limits: z.array(PublicationLimit),
  /**
   * An explicit extra: true holds the case out whatever its id hashes to. Cases added after the pre-registration
   * are held out without this flag (see `splitterFor`). The split itself is never stored; see `splitOf`.
   */
  added_after_first_live_run: z.boolean().optional(),
});
export type GoldenCase = z.infer<typeof GoldenCase>;

export const GoldenSet = z
  .object({
    version: z.literal(1),
    compiled_at_pt: z.string().min(1),
    covered_platforms: z.array(Platform),
    not_covered_platforms: z.array(Platform),
    cases: z.array(GoldenCase).min(12).max(80),
  })
  .superRefine((set, ctx) => {
    const seen = new Set<string>();
    set.cases.forEach((c, i) => {
      if (seen.has(c.id)) {
        ctx.addIssue({ code: "custom", path: ["cases", i, "id"], message: `duplicate id ${c.id}` });
      }
      seen.add(c.id);
      const { kind, target_platform, target_date } = c.scoring;
      const epoch = target_platform === "x" || target_platform === "reddit" || target_platform === "web" ? PLATFORM_EPOCH[target_platform] : null;
      if (epoch && ["exact", "upper_bound", "event_date"].includes(kind) && target_date.slice(0, 10) < epoch) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", i, "scoring", "target_date"],
          message: `${c.id}: a ${kind} target on ${target_platform} cannot be before ${epoch}, when ${target_platform} could first hold a post; a copy dated at ${target_date} cannot exist, so the case could never be hit. Use upper_bound with the earliest dated copy, or origin_unknown`,
        });
      }
      const stamp = c.scoring.target_source_url ? waybackStamp(c.scoring.target_source_url) : null;
      if (stamp && stamp !== c.scoring.target_date) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", i, "scoring", "target_source_url"],
          message: `${c.id}: the Wayback timestamp in target_source_url is ${stamp}, but target_date is ${c.scoring.target_date}`,
        });
      }
      const rejected = new Set(c.scoring.rejected_copies ?? []);
      for (const u of c.scoring.confirmed_older_copies) {
        if (rejected.has(u)) {
          ctx.addIssue({ code: "custom", path: ["cases", i, "scoring"], message: `${u} is both confirmed and rejected` });
        }
      }
      const isNegative = c.category === "negative_proxy";
      if (!isNegative && c.factcheck_urls.length === 0) {
        ctx.addIssue({ code: "custom", path: ["cases", i], message: "needs a fact check" });
      }
      if (!isNegative && c.verified_by.length === 0) {
        ctx.addIssue({ code: "custom", path: ["cases", i], message: "needs a verifying quote" });
      }
      if (c.trace_input.kind === "image_url" && c.trace_input.posted_at !== undefined) {
        if (!isNegative || c.trace_input.posted_at !== c.scoring.input_date) {
          ctx.addIssue({
            code: "custom",
            path: ["cases", i, "trace_input", "posted_at"],
            message: "posted_at is for negative proxies only and must equal scoring.input_date",
          });
        }
      }
      if (isNegative && c.scoring.kind !== "nothing_earlier") {
        ctx.addIssue({
          code: "custom",
          path: ["cases", i, "scoring", "kind"],
          message: "negative_proxy cases are scored as nothing_earlier",
        });
      }
    });
  });
export type GoldenSet = z.infer<typeof GoldenSet>;

export const Chip = z.object({
  id: z.string().min(1),
  label: z.string().refine((l) => wordCount(l) <= 3, { message: "label must be at most 3 words" }),
  why: z.string().min(1),
  /**
   * What the web app shows for the chip's input, in place of the link: platform and month only,
   * e.g. "X post, Oct 2024". Never a handle, a URL or a path.
   */
  display_label: z
    .string()
    .min(1)
    .refine((l) => !/[@/]|https?:|www\./i.test(l), { message: "display_label must not contain a handle, URL or path" }),
  /**
   * The case's `trace_input.url`: what the server traces when the chip is picked. It can carry a private
   * account's handle, so it is never rendered and never sent to the browser: the client sends the chip `id`
   * and the server looks the link up. Show `display_label` instead.
   */
  link: HttpsUrl,
  /**
   * The case's `trace_input.posted_at`, when it has one: the server passes it to core with the link, so a
   * fresh photo is compared against its own upload time and a later mirror is never shown as the earliest copy.
   */
  posted_at: UtcDateTime.optional(),
  /** Where a judge can read why this example is known: the case's first fact check, or the Commons page for a negative proxy. */
  source: z.object({ outlet: z.string().min(1), url: HttpsUrl }),
  /** True until the chip's case hit (or passed) in a recorded live golden run. */
  provisional: z.boolean(),
});
export type Chip = z.infer<typeof Chip>;

export const Chips = z.object({
  version: z.literal(3),
  status: z.string().min(1),
  chips: z.array(Chip).min(4).max(6),
});
export type Chips = z.infer<typeof Chips>;
