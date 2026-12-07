import { z } from "zod";

/** Platforms Headwater searches (via Desearch SN22 and Data Universe SN13). */
export const COVERED_PLATFORMS = ["x", "reddit", "web"] as const;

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

export const Post = z.object({
  platform: Platform,
  url: HttpsUrl.nullable(),
  url_status: z
    .enum(["cited_in_factcheck", "cited_deleted", "archived_only", "not_public"])
    .nullable(),
  date: IsoDate.nullable(),
  date_source: DateSource.nullable(),
  caption_excerpt: z.string().nullable(),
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

export const TraceInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("post_url"), url: HttpsUrl }),
  z.object({ kind: z.literal("image_url"), url: HttpsUrl }),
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
 * - nothing_earlier: the correct receipt finds no copy older than the input.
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
});
export type GoldenCase = z.infer<typeof GoldenCase>;

export const GoldenSet = z
  .object({
    version: z.literal(1),
    compiled_at_pt: z.string().min(1),
    covered_platforms: z.array(Platform),
    not_covered_platforms: z.array(Platform),
    cases: z.array(GoldenCase).min(12).max(22),
  })
  .superRefine((set, ctx) => {
    const seen = new Set<string>();
    set.cases.forEach((c, i) => {
      if (seen.has(c.id)) {
        ctx.addIssue({ code: "custom", path: ["cases", i, "id"], message: `duplicate id ${c.id}` });
      }
      seen.add(c.id);
      const isNegative = c.category === "negative_proxy";
      if (!isNegative && c.factcheck_urls.length === 0) {
        ctx.addIssue({ code: "custom", path: ["cases", i], message: "needs a fact check" });
      }
      if (!isNegative && c.verified_by.length === 0) {
        ctx.addIssue({ code: "custom", path: ["cases", i], message: "needs a verifying quote" });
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

export const Chips = z.object({
  version: z.literal(1),
  chips: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().refine((l) => wordCount(l) <= 3, { message: "label must be at most 3 words" }),
        why: z.string().min(1),
      }),
    )
    .min(4)
    .max(6),
});
export type Chips = z.infer<typeof Chips>;
