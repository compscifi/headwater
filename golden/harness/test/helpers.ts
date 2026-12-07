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

/** The same receipt relabelled as live, so scoring tests can exercise the live-only hit rate. */
export const asLive = (r: Receipt): Receipt =>
  edit(r, (d) => {
    d.mode = "live";
    for (const c of d.calls) c.mode = "live";
  });

/** Moves the headwater (and its copy) to a new date, URL and match result. */
export function withHeadwater(
  r: Receipt,
  patch: { posted_at: string; url?: string; verified?: boolean; method?: Receipt["copies"][number]["match"]["method"] },
): Receipt {
  return edit(r, (d) => {
    const copy = d.copies.find((c) => c.copy_id === d.headwater.copy_id);
    if (!copy) throw new Error("fixture headwater has no copy");
    const url = patch.url ?? copy.url;
    Object.assign(copy, { posted_at: patch.posted_at, url });
    copy.match = { ...copy.match, verified: patch.verified ?? true, method: patch.method ?? copy.match.method };
    Object.assign(d.headwater, { posted_at: patch.posted_at, url });
  });
}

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
