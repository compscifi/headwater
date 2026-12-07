import { createAdapters, fixtureVerifyMatch, MemoryRawStore, traceReceipt } from "@headwater/core";
import { Receipt } from "../src/receipt.js";
import type { GoldenCase } from "../src/schema.js";

export const FIXTURE_VIRAL_URL = "https://x.com/example_viral/status/1991000000000000001";

/** A real receipt from core in fixture mode (its recycled-photo scenario, no network). */
export async function fixtureReceipt(): Promise<Receipt> {
  return traceReceipt(
    { kind: "x_url", url: FIXTURE_VIRAL_URL },
    {
      adapters: createAdapters({ mode: "fixture", scenario: "recycled-photo" }),
      verifyMatch: fixtureVerifyMatch("recycled-photo"),
      rawStore: new MemoryRawStore(),
      now: () => new Date("2026-12-06T12:00:00Z"),
      receiptId: "rcpt_golden_test",
    },
  );
}

const edit = (r: Receipt, fn: (draft: Receipt) => void): Receipt => {
  const draft = structuredClone(r);
  fn(draft);
  return Receipt.parse(draft);
};

/**
 * The same receipt relabelled as live, so scoring tests can exercise the live-only hit rate.
 * Desearch costs become header-reported and the rest list-price estimates, as on real live calls.
 */
export const asLive = (r: Receipt): Receipt =>
  edit(r, (d) => {
    Object.assign(d, { mode: "live", fixture: false, fixture_kinds: [] });
    for (const c of d.calls) {
      Object.assign(c, { mode: "live", fixture_kind: null, fixture_source: null });
      if (c.cost_usd !== null) c.cost_source = c.subnet === "desearch" ? "x_desearch_cost_usd_header" : "estimate_from_list_price";
    }
    const sum = (source: string) => d.calls.filter((c) => c.cost_source === source).reduce((n, c) => n + (c.cost_usd ?? 0), 0);
    d.cost = { reported_usd: sum("x_desearch_cost_usd_header"), estimated_usd: sum("estimate_from_list_price"), fixture_usd: 0, unpriced_calls: 0 };
  });

type MatchMethod = Receipt["copies"][number]["match"]["method"];

/** Moves the headwater (and its copy) to a new date, URL and match result. */
export function withHeadwater(
  r: Receipt,
  patch: { posted_at: string; url?: string; verified?: boolean; method?: MatchMethod; not_checked?: boolean },
): Receipt {
  return edit(r, (d) => {
    const copy = d.copies.find((c) => c.copy_id === d.headwater.copy_id);
    if (!copy) throw new Error("fixture headwater has no copy");
    const url = patch.url ?? copy.url;
    Object.assign(copy, { posted_at: patch.posted_at, url });
    copy.match = { ...copy.match, verified: patch.verified ?? true, method: patch.method ?? copy.match.method };
    if (patch.not_checked) Object.assign(copy, { state: "not_checked", reason: "Not compared: the image could not be loaded" });
    Object.assign(d.headwater, { posted_at: patch.posted_at, url });
  });
}

/** Adds a copy the matcher never answered for: `not_checked`, `match.method: "not_compared"`. */
export const withUncheckedCopy = (r: Receipt, posted_at: string): Receipt =>
  edit(r, (d) => {
    const base = d.copies[0];
    if (!base) throw new Error("fixture has no copies");
    const reason = "Not compared: no answer within the 12 s per-candidate limit";
    d.copies.unshift({
      ...structuredClone(base),
      copy_id: "x_unchecked",
      url: "https://x.com/someone/status/1700000000000000000",
      posted_at,
      state: "not_checked",
      reason,
      match: { method: "not_compared", phash_distance: null, dhash_distance: null, inliers: null, inlier_ratio: null, verified: false, reason },
    });
  });

/** Moves every copy, and a `result` headwater, later or earlier by `deltaMs`, keeping their order. */
export const withCopiesShifted = (r: Receipt, deltaMs: number): Receipt =>
  edit(r, (d) => {
    const shift = (iso: string) => new Date(Date.parse(iso) + deltaMs).toISOString();
    for (const c of d.copies) c.posted_at = shift(c.posted_at);
    if (d.headwater.posted_at) d.headwater.posted_at = shift(d.headwater.posted_at);
  });

/** A headwater row in a state other than `result`. */
export const withoutHeadwater = (r: Receipt, state: "none_found" | "not_checked", reason: string): Receipt =>
  edit(r, (d) => {
    Object.assign(d.headwater, { state, reason, copy_id: null, url: null, author: null, posted_at: null, caption: null, gap_ms: null });
  });

/**
 * The critic's probe: a `result` headwater that names one unrelated URL dated 2001,
 * linked to a call but backed by no copy the matcher confirmed.
 */
export const constantFakeHeadwater = (r: Receipt): Receipt =>
  edit(r, (d) => {
    Object.assign(d.headwater, {
      copy_id: "copy_fake",
      url: "https://example.com/unrelated.jpg",
      posted_at: "2001-01-01T00:00:00.000Z",
    });
  });

export function makeCase(scoring: Partial<GoldenCase["scoring"]>, extra: Partial<GoldenCase> = {}): GoldenCase {
  return {
    id: "test-case",
    category: "recycled_old_photo",
    tags: [],
    trace_input: { kind: "post_url", url: FIXTURE_VIRAL_URL },
    expected_earliest: { platform: "x" },
    media: { type: "image" },
    ...extra,
    scoring: {
      target_platform: "x",
      target_date: "2026-02-01T00:00:00Z",
      kind: "upper_bound",
      input_date: "2026-11-20T14:05:00Z",
      note: "test",
      confirmed_older_copies: [],
      ...scoring,
    },
  } as GoldenCase;
}
