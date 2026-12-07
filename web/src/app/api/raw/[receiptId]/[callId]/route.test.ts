import { afterEach, describe, expect, it, vi } from "vitest";

import type { RawDocument } from "@headwater/core";

import { sharedRawCache } from "@/server/raw-cache";

import { GET } from "./route";

const doc: RawDocument = {
  call_id: "c001_desearch",
  receipt_id: "rcpt_test_1",
  subnet: "desearch",
  netuid: 22,
  mode: "fixture",
  fixture_source: "hand-written",
  recorded_at: "2026-12-07T00:00:00.000Z",
  request: { method: "GET", url: "https://api.desearch.ai/twitter", headers: { authorization: "[redacted]" }, body: null },
  response: { status: 200, headers: {}, body: [{ text: "a post that mentions secret-key-value by accident" }] },
  error: null,
  redactions: [],
};

const call = (receiptId: string, callId: string) => GET(new Request("http://localhost/x"), { params: Promise.resolve({ receiptId, callId }) });

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/raw/[receiptId]/[callId]", () => {
  it("serves a stored document as JSON, with any configured key value scrubbed", async () => {
    vi.stubEnv("DESEARCH_API_KEY", "secret-key-value");
    sharedRawCache().put(doc);
    const response = await call("rcpt_test_1", "c001_desearch");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain("secret-key-value");
    expect(JSON.parse(text)).toMatchObject({ call_id: "c001_desearch", subnet: "desearch", netuid: 22 });
  });

  it("answers 404 for an unknown call and for ids that are not plain identifiers", async () => {
    expect((await call("rcpt_test_1", "c999_desearch")).status).toBe(404);
    expect((await call("..", "c001_desearch")).status).toBe(404);
    expect((await call("rcpt_test_1", "c001/../../etc")).status).toBe(404);
    expect(await (await call("nope", "nope")).json()).toEqual({ error: "not found" });
  });
});
