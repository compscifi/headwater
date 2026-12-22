import { z } from "zod";

export const RECEIPT_SCHEMA_VERSION = "headwater.receipt.v1" as const;

export const NOT_COVERED = ["Facebook", "Instagram", "TikTok", "Telegram"] as const;

const IsoTime = z.iso.datetime({ offset: true });

export const SubnetName = z.enum(["desearch", "data_universe", "chutes", "its_ai", "local"]);
export type SubnetName = z.infer<typeof SubnetName>;

export const NETUID: Record<SubnetName, number | null> = {
  desearch: 22,
  data_universe: 13,
  chutes: 64,
  its_ai: 32,
  local: null,
};

export const Platform = z.enum(["x", "reddit", "web", "upload", "text"]);
export type Platform = z.infer<typeof Platform>;

export const RowState = z.enum(["result", "none_found", "not_checked", "not_applicable"]);
export type RowState = z.infer<typeof RowState>;

/**
 * Provenance every receipt row carries. A `result` row must name the call that
 * produced it; the other states carry a human reason instead and may have no call.
 */
const rowFields = {
  platform: Platform.nullable(),
  subnet: SubnetName,
  netuid: z.number().int().nullable(),
  call_id: z.string().nullable(),
  raw_response_url: z.string().nullable(),
  related_call_ids: z.array(z.string()).default([]),
  state: RowState,
  reason: z.string().nullable(),
};

type RowShape = {
  state: RowState;
  call_id: string | null;
  raw_response_url: string | null;
  reason: string | null;
};

function checkRow(row: RowShape, ctx: z.RefinementCtx): void {
  if (row.state === "result") {
    if (!row.call_id) ctx.addIssue({ code: "custom", message: "a result row needs call_id", path: ["call_id"] });
    if (!row.raw_response_url) {
      ctx.addIssue({ code: "custom", message: "a result row needs raw_response_url", path: ["raw_response_url"] });
    }
  } else if (!row.reason) {
    ctx.addIssue({ code: "custom", message: `a ${row.state} row needs a reason`, path: ["reason"] });
  }
}

export const ReceiptInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("x_url"), url: z.url() }),
  z.object({ kind: z.literal("reddit_url"), url: z.url() }),
  z.object({
    kind: z.literal("image_upload"),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    mime: z.string(),
    byte_length: z.number().int().nonnegative(),
    filename: z.string().nullable(),
  }),
  z.object({ kind: z.literal("image_url"), url: z.url() }),
  z.object({ kind: z.literal("text"), text: z.string().min(1) }),
]);
export type ReceiptInput = z.infer<typeof ReceiptInput>;

/**
 * What the matcher package returns (`MatchEvidence` in matcher/src/verify.ts). Core validates every
 * answer against this before using it.
 */
export const MatcherEvidence = z
  .object({
    method: z.enum(["perceptual_hash", "orb_ransac", "none"]),
    phash_distance: z.number().int().min(0).max(64),
    dhash_distance: z.number().int().min(0).max(64),
    inliers: z.number().int().nonnegative(),
    inlier_ratio: z.number().min(0).max(1),
    verified: z.boolean(),
    reason: z.string(),
  })
  .refine((m) => m.verified === (m.method !== "none"), {
    message: "verified must be true exactly when method is perceptual_hash or orb_ransac",
    path: ["verified"],
  });
export type MatcherEvidence = z.infer<typeof MatcherEvidence>;

/**
 * `perceptual_hash`, `orb_ransac`: the matcher confirmed a copy. `none`: the matcher compared and rejected it.
 * `text_exact`: text input, checked by exact substring. `not_compared`: the candidate could not be checked.
 */
export const MatchMethod = z.enum(["perceptual_hash", "orb_ransac", "none", "text_exact", "not_compared"]);
export type MatchMethod = z.infer<typeof MatchMethod>;

/** The only methods that may confirm a copy. See "Confirmed match" in core/README.md. */
export const CONFIRMING_METHODS: readonly MatchMethod[] = ["perceptual_hash", "orb_ransac", "text_exact"];

export const MatchEvidence = z
  .object({
    method: MatchMethod,
    phash_distance: z.number().nullable(),
    dhash_distance: z.number().nullable(),
    inliers: z.number().int().nullable(),
    inlier_ratio: z.number().min(0).max(1).nullable(),
    verified: z.boolean(),
    reason: z.string(),
  })
  .refine((m) => !m.verified || CONFIRMING_METHODS.includes(m.method), {
    message: "only perceptual_hash, orb_ransac or text_exact can confirm a copy",
    path: ["verified"],
  });
export type MatchEvidence = z.infer<typeof MatchEvidence>;

export const ViralPost = z
  .object({
    ...rowFields,
    url: z.string().nullable(),
    author: z.string().nullable(),
    posted_at: IsoTime.nullable(),
    caption: z.string().nullable(),
    media_url: z.string().nullable(),
  })
  .superRefine(checkRow);
export type ViralPost = z.infer<typeof ViralPost>;

export const Describe = z
  .object({
    ...rowFields,
    model: z.string().nullable(),
    ocr_text: z.string().nullable(),
    scene: z.string().nullable(),
    entities: z.array(z.string()),
    queries: z.array(z.array(z.string())),
    query_source: z.enum(["chutes", "caption_keywords", "none"]),
  })
  .superRefine(checkRow);
export type Describe = z.infer<typeof Describe>;

export const Copy = z
  .object({
    ...rowFields,
    copy_id: z.string(),
    url: z.string(),
    author: z.string().nullable(),
    posted_at: IsoTime,
    caption: z.string(),
    media_url: z.string().nullable(),
    /** Set when the image is one we made ourselves for a sample receipt: what it is, in one sentence. */
    image_note: z.string().nullable().default(null),
    match: MatchEvidence,
  })
  .superRefine(checkRow);
export type Copy = z.infer<typeof Copy>;

export const Headwater = z
  .object({
    ...rowFields,
    copy_id: z.string().nullable(),
    url: z.string().nullable(),
    author: z.string().nullable(),
    posted_at: IsoTime.nullable(),
    caption: z.string().nullable(),
    gap_ms: z.number().nullable(),
  })
  .superRefine(checkRow);
export type Headwater = z.infer<typeof Headwater>;

export const DriftLabel = z.enum(["same_claim", "context_added", "context_removed", "contradicts"]);
export type DriftLabel = z.infer<typeof DriftLabel>;

export const DriftQuote = z.object({
  side: z.enum(["headwater", "viral"]),
  text: z.string(),
  verified: z.boolean(),
});
export type DriftQuote = z.infer<typeof DriftQuote>;

export const Drift = z
  .object({
    ...rowFields,
    model: z.string().nullable(),
    label: DriftLabel.nullable(),
    quotes: z.array(DriftQuote),
  })
  .superRefine(checkRow);
export type Drift = z.infer<typeof Drift>;

export const TextCheckItem = z.object({
  target: z.enum(["viral", "headwater"]),
  chars: z.number().int(),
  score: z.number().min(0).max(1).nullable(),
  call_id: z.string().nullable(),
  raw_response_url: z.string().nullable(),
  reason: z.string().nullable(),
});

export const TextCheck = z
  .object({
    ...rowFields,
    items: z.array(TextCheckItem),
  })
  .superRefine(checkRow);
export type TextCheck = z.infer<typeof TextCheck>;

export const AmplifierAccount = z.object({
  platform: Platform,
  username: z.string(),
  followers: z.number().int().nullable(),
  matching_posts: z.number().int(),
  recent_posts_sampled: z.number().int().nullable(),
  call_id: z.string(),
  raw_response_url: z.string(),
});

export const MentionBucket = z.object({
  start: IsoTime,
  end: IsoTime,
  x: z.number().int().nullable(),
  reddit: z.number().int().nullable(),
});

export const Amplifiers = z
  .object({
    ...rowFields,
    /** The spread window searched: the viral post's time through up to three days after it. Null when the post is under an hour old. */
    window: z.object({ start: IsoTime, end: IsoTime }).nullable(),
    /** Accounts are matched by text query; their images are not compared. Always false for now; the UI must say so. */
    images_verified: z.boolean(),
    accounts: z.array(AmplifierAccount),
    mention_curve: z.array(MentionBucket),
  })
  .superRefine(checkRow);
export type Amplifiers = z.infer<typeof Amplifiers>;

export const WebLead = z.object({
  title: z.string(),
  link: z.string(),
  snippet: z.string(),
  /** The day the web index dates the page, always before the traced post's day; null when the search had no dates. */
  published_date: z.string().nullable().default(null),
  call_id: z.string(),
  raw_response_url: z.string(),
});

export const SearchedSource = z.object({
  subnet: SubnetName,
  netuid: z.number().int().nullable(),
  platform: Platform,
  endpoint: z.string(),
  /** Requests actually sent, and how many of those failed. */
  calls: z.number().int(),
  failed_calls: z.number().int(),
  /** Planned requests never sent because a deadline passed, the trace was cancelled or the budget ran out. */
  not_sent: z.number().int(),
  state: RowState,
  reason: z.string().nullable(),
});

export const Searched = z.object({
  sources: z.array(SearchedSource),
  windows: z.array(z.object({ label: z.string(), start: IsoTime, end: IsoTime })),
  /** Every query Chutes wrote. */
  queries: z.array(z.string()),
  /** Every query that left in at least one request: the ones above, and the broad forms built from their terms (`queries.ts`). */
  queries_sent: z.array(z.string()),
  /** Queries Chutes wrote that no request carried, and why. */
  queries_unsent: z.array(z.object({ query: z.string(), reason: z.enum(["per_window_limit", "deadline", "no_adapter"]) })),
  not_covered: z.array(z.string()),
  candidates: z.object({
    found: z.number().int(),
    earlier_than_viral: z.number().int(),
    /** Earlier candidates that could be compared at all (have an image, or text for a text input). */
    comparable: z.number().int(),
    /** Compared by the matcher (or the exact text check) and given a verdict. */
    compared: z.number().int(),
    /** Comparable but never given a verdict: matcher unavailable, deadline, unreadable image, or over the limit. */
    not_compared: z.number().int(),
    verified: z.number().int(),
  }),
});
export type Searched = z.infer<typeof Searched>;

export const CallOutcome = z.enum([
  "ok",
  "http_error",
  "payment_required",
  "rate_limited",
  "timeout",
  "network_error",
  "schema_error",
  "fixture_missing",
]);
export type CallOutcome = z.infer<typeof CallOutcome>;

export const RedactedRequest = z.object({
  method: z.string(),
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.unknown().nullable(),
});
export type RedactedRequest = z.infer<typeof RedactedRequest>;

export const CallRecord = z.object({
  call_id: z.string(),
  subnet: SubnetName,
  netuid: z.number().int().nullable(),
  endpoint: z.string(),
  request: RedactedRequest,
  http_status: z.number().int().nullable(),
  outcome: CallOutcome,
  attempts: z.number().int().min(1),
  started_at: IsoTime,
  duration_ms: z.number().nonnegative(),
  cost_usd: z.number().nonnegative().nullable(),
  /** `fixture` means the number came from replayed data: shown for reference, never counted as spend. */
  cost_source: z.enum(["x_desearch_cost_usd_header", "body_cost_usd", "estimate_from_list_price", "fixture"]).nullable(),
  /** `local` marks work done by Headwater itself (upload hashing), never a subnet call. */
  mode: z.enum(["live", "fixture", "local"]),
  fixture_source: z.string().nullable(),
  /** Fixture calls only: replayed from a recorded live response, or hand-written from the docs. */
  fixture_kind: z.enum(["hand_written", "recorded"]).nullable().default(null),
  raw_response_url: z.string().nullable(),
  error: z.string().nullable(),
});
export type CallRecord = z.infer<typeof CallRecord>;

export const StepTiming = z.object({
  step: z.string(),
  started_at: IsoTime,
  duration_ms: z.number().nonnegative(),
});

export const Receipt = z.object({
  schema_version: z.literal(RECEIPT_SCHEMA_VERSION),
  receipt_id: z.string(),
  created_at: IsoTime,
  /** From the subnet calls actually made: `local` when none was made, `mixed` when live and fixture calls are both present. */
  mode: z.enum(["live", "fixture", "mixed", "local"]),
  /** True when any subnet answer here was replayed from a fixture. The UI must badge such a receipt. */
  fixture: z.boolean(),
  /** Which kinds of fixture were replayed, for the badge text. Empty for a fully live receipt. */
  fixture_kinds: z.array(z.enum(["hand_written", "recorded"])),
  reference_time: IsoTime,
  input: ReceiptInput,
  viral_post: ViralPost,
  describe: Describe,
  copies: z.array(Copy),
  headwater: Headwater,
  drift: Drift,
  text_check: TextCheck,
  amplifiers: Amplifiers,
  web_leads: z.array(WebLead),
  searched: Searched,
  notes: z.array(z.string()),
  calls: z.array(CallRecord),
  timings: z.object({ total_ms: z.number().nonnegative(), steps: z.array(StepTiming) }),
  cost: z.object({
    /** Live calls only: what the subnet reported (Desearch header or body). */
    reported_usd: z.number().nonnegative(),
    /** Live calls only: list-price estimates where no cost was reported. */
    estimated_usd: z.number().nonnegative(),
    /** Fixture calls: the same arithmetic on replayed data. Never spend; never add it to the two above. */
    fixture_usd: z.number().nonnegative(),
    /** Successful live calls with no reported or estimated cost. */
    unpriced_calls: z.number().int(),
  }),
});
export type Receipt = z.infer<typeof Receipt>;
