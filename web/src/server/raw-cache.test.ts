import { describe, expect, it } from "vitest";

import type { RawDocument } from "@headwater/core";

import { RawCache } from "./raw-cache";

const doc = (receipt: string, call: string): RawDocument => ({
  call_id: call,
  receipt_id: receipt,
  subnet: "chutes",
  netuid: 64,
  mode: "fixture",
  fixture_source: null,
  recorded_at: "2026-12-07T00:00:00.000Z",
  request: { method: "POST", url: "https://llm.chutes.ai/v1/chat/completions", headers: {}, body: null },
  response: null,
  error: null,
  redactions: [],
});

describe("RawCache", () => {
  it("returns a stored document until its time is up", () => {
    const cache = new RawCache(10, 1000);
    cache.put(doc("r1", "c1"), 0);
    expect(cache.get("r1", "c1", 999)?.call_id).toBe("c1");
    expect(cache.get("r1", "c1", 1000)).toBeNull();
  });

  it("keeps at most maxDocs, dropping the oldest first", () => {
    const cache = new RawCache(2, 10_000);
    cache.put(doc("r", "a"), 0);
    cache.put(doc("r", "b"), 1);
    cache.put(doc("r", "c"), 2);
    expect(cache.get("r", "a", 3)).toBeNull();
    expect(cache.get("r", "b", 3)).not.toBeNull();
    expect(cache.get("r", "c", 3)).not.toBeNull();
  });
});
