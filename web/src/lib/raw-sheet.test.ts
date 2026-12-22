import { describe, expect, it } from "vitest";

import { askedOf, callFromHash, offlineKind, rawHash, sheetBody, sheetHeader } from "./raw-sheet";

describe("#raw= deep links", () => {
  it("round-trips a call id, including characters a hash must escape", () => {
    for (const id of ["c004_desearch", "c12_data_universe", "a b/c#d&e"]) expect(callFromHash(rawHash(id))).toBe(id);
    expect(rawHash("c004_desearch")).toBe("#raw=c004_desearch");
  });

  it("reads only a well-formed #raw= hash", () => {
    expect(callFromHash("")).toBeNull();
    expect(callFromHash("#")).toBeNull();
    expect(callFromHash("#raw=")).toBeNull();
    expect(callFromHash("#raw=%20")).toBeNull();
    expect(callFromHash("#search-30d")).toBeNull();
    expect(callFromHash("#raw=c1&x=2")).toBeNull();
    expect(callFromHash("#raw=%E0%A4%A")).toBeNull();
    expect(callFromHash("raw=c1")).toBeNull();
    expect(callFromHash("#raw=c1_desearch")).toBe("c1_desearch");
  });
});

const tw = { call_id: "c004_desearch", endpoint: "GET /twitter", netuid: 22, platform: "X" };
const doc = (extra: Record<string, unknown>) => ({
  subnet: "desearch",
  recorded_at: "2026-12-08T01:12:00Z",
  request: { method: "GET", url: "https://api.desearch.ai/twitter?query=lightning+eiffel&start_date=2025-11-20T14%3A05%3A00Z", body: null },
  response: { status: 200, headers: { "X-Desearch-Cost-Usd": "0.00170" }, body: [] },
  error: null,
  ...extra,
});

describe("the sheet's header", () => {
  it("names an offline answer as offline and says it was written by hand, never as a subnet response", () => {
    const head = sheetHeader({ ...tw, mode: "fixture" }, doc({ mode: "fixture", fixture_source: "desearch/demo-eiffel.twitter.json: hand-written from https://api.desearch.ai/openapi.json" }));
    expect(head.where).toBe("X · SN22 Desearch · offline");
    expect(head.when).toBe("Offline, 8 Dec 2026, 01:12 UTC. Written by hand from the API documentation; no subnet was called.");
    expect(head.cost).toBe("$0.00170 · written by hand, nothing was charged");
    expect(head.what).toBe("GET /twitter");
    expect(head.call).toBe("c004_desearch");
    expect(head.status).toBe("HTTP 200");
  });

  it("tells a recording from a hand-written file by core's rule", () => {
    const recorded = doc({ mode: "fixture", fixture_source: "chutes/recorded-2026-12-06.models.json: recorded live: GET https://llm.chutes.ai/v1/models" });
    expect(offlineKind({ mode: "fixture" }, recorded)).toBe("recorded");
    expect(offlineKind({ mode: "fixture", fixture_kind: "hand_written" }, recorded)).toBe("hand_written");
    expect(offlineKind({ mode: "live" }, doc({ mode: "live" }))).toBeNull();
    expect(sheetHeader({ ...tw, mode: "fixture" }, recorded).when).toBe("Offline, 8 Dec 2026, 01:12 UTC. An earlier recording of a real call; no subnet was called this time.");
  });

  it("gives a live call its time and real cost header, and a timed-out call its stored error", () => {
    const head = sheetHeader({ ...tw, mode: "live" }, doc({ mode: "live" }));
    expect(head.where).toBe("X · SN22 Desearch");
    expect(head.when).toBe("Called 8 Dec 2026, 01:12 UTC");
    expect(head.cost).toBe("$0.00170");
    // POST /search reports its cost in the body instead.
    const index = sheetHeader({ ...tw, endpoint: "POST /search", mode: "live" }, doc({ response: { status: 200, headers: {}, body: { results: [], cost_usd: 0.003 } } }));
    expect(index.cost).toBe("$0.003");
    const timedOut = sheetHeader({ ...tw, mode: "live" }, doc({ mode: "live", response: null, error: "no answer within 20000 ms" }));
    expect(timedOut.status).toBe("no answer within 20000 ms");
    expect(timedOut.cost).toBeNull();
    expect(sheetBody(doc({ response: null, error: "no answer within 20000 ms" }), "GET /twitter", { strings: [] })).toEqual({ kind: "none", reason: "no answer within 20000 ms" });
  });

  it("lists what was asked: the query string, then a body's scalars", () => {
    expect(askedOf(doc({}))).toEqual([
      ["query", "lightning eiffel"],
      ["start_date", "2025-11-20T14:05:00Z"],
    ]);
    expect(askedOf({ request: { url: "https://x/y", body: { source: "Reddit", keywords: ["r/all", "eiffel"], usernames: [], limit: 50, messages: [{}, {}] } } })).toEqual([
      ["source", "Reddit"],
      ["keywords", "r/all, eiffel"],
      ["limit", "50"],
      ["messages", "2 messages"],
    ]);
  });
});

describe("the sheet's body", () => {
  it("shows plain text past the 200 KB cap, and says when no field map exists", () => {
    const big = doc({ response: { status: 200, headers: {}, body: [{ text: "x".repeat(210 * 1024) }] } });
    expect(sheetBody(big, "GET /twitter", { strings: [] }).kind).toBe("plain");
    const unmapped = sheetBody(doc({ response: { status: 200, headers: {}, body: { a: 1 } } }), "GET /unknown", { strings: [] });
    expect(unmapped.kind === "lines" && unmapped.view.mapped).toBe(false);
  });
});
