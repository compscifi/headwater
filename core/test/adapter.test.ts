import http2 from "node:http2";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataUniverseAdapter } from "../src/adapters/dataUniverse.ts";
import { DesearchAdapter } from "../src/adapters/desearch.ts";
import { http2Fetch } from "../src/adapters/http2Fetch.ts";
import { ItsAiAdapter } from "../src/adapters/itsAi.ts";
import { REDACTED, redactBody, redactHeaders, redactUrl } from "../src/redact.ts";
import { expectAdapterError, hang, http2Server, json, makeCtx, scriptedFetch } from "./helpers.ts";

const KEY = "dsk_live_0123456789abcdef";
const window = { start_date: "2026-11-01T00:00:00Z", end_date: "2026-11-20T00:00:00Z" };
const tweet = {
  id: "1",
  text: "shark on the highway",
  created_at: "2026-11-02T10:00:00+00:00",
  user: { username: "someone", followers_count: 10 },
  media: [{ media_url: "https://pbs.twimg.com/media/a.jpg", type: "photo" }],
};

function desearch(fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) {
  const delays: number[] = [];
  const adapter = new DesearchAdapter({
    mode: "live",
    apiKey: KEY,
    fetchImpl,
    sleep: async (ms) => {
      delays.push(ms);
    },
    ...extra,
  });
  return { adapter, delays };
}

describe("live adapter behaviour", () => {
  it("backs off on 429 using Retry-After, then succeeds", async () => {
    const { impl, seen } = scriptedFetch([
      () => json(429, { detail: "Rate limit reached", rate_limit: { retry_after_seconds: 3 } }, { "retry-after": "2" }),
      () => json(429, { detail: "Rate limit reached", rate_limit: { retry_after_seconds: 3 } }),
      () => json(200, [tweet], { "x-desearch-cost-usd": "0.0017" }),
    ]);
    const { adapter, delays } = desearch(impl);
    const { ctx, calls } = makeCtx();
    const { posts, result } = await adapter.searchX(ctx, { query: "shark highway", ...window });
    expect(seen).toHaveLength(3);
    expect(delays).toEqual([2000, 3000]);
    expect(posts[0]?.media[0]?.url).toBe("https://pbs.twimg.com/media/a.jpg");
    expect(result.call.attempts).toBe(3);
    expect(result.call.outcome).toBe("ok");
    expect(result.call.cost_usd).toBe(0.0017);
    expect(result.call.cost_source).toBe("x_desearch_cost_usd_header");
    expect(calls).toHaveLength(1);
  });

  it("falls back to exponential backoff when no retry hint is given, and gives up after maxRetries", async () => {
    const { impl, seen } = scriptedFetch([() => json(429, { detail: "slow down" })]);
    const { adapter, delays } = desearch(impl, { maxRetries: 3, backoffBaseMs: 100 });
    const { ctx } = makeCtx();
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("rate_limited");
    expect(seen).toHaveLength(4);
    expect(delays).toEqual([100, 200, 400]);
    expect(err.call?.attempts).toBe(4);
  });

  it("does not retry a 402 and reports it as out of credits", async () => {
    const { impl, seen } = scriptedFetch([() => json(402, { error: "insufficient_balance" })]);
    const { adapter, delays } = desearch(impl);
    const { ctx, rawStore } = makeCtx();
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("payment_required");
    expect(seen).toHaveLength(1);
    expect(delays).toEqual([]);
    expect(err.call?.outcome).toBe("payment_required");
    expect(err.call?.raw_response_url).toBeTruthy();
    expect(rawStore.docs.size).toBe(1);
  });

  it("turns a hung call into a timeout with the raw record kept", async () => {
    const { impl } = scriptedFetch([hang]);
    const { adapter } = desearch(impl, { timeoutMs: 30 });
    const { ctx, rawStore } = makeCtx();
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("timeout");
    expect(err.call?.http_status).toBeNull();
    const doc = await rawStore.get("rcpt_test", err.call!.call_id);
    expect(doc?.response).toBeNull();
    expect(doc?.error).toMatch(/no answer within 30 ms/);
  });

  it("aborts in-flight calls when the step deadline passes", async () => {
    const { impl } = scriptedFetch([hang]);
    const { adapter } = desearch(impl, { timeoutMs: 10_000 });
    const ac = new AbortController();
    const { ctx } = makeCtx({ signal: ac.signal });
    setTimeout(() => ac.abort(new Error("step deadline")), 20);
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("timeout");
  });

  it("fails a response that does not match the documented shape as a schema error", async () => {
    const { impl } = scriptedFetch([() => json(200, { unexpected: true })]);
    const { adapter } = desearch(impl);
    const { ctx, calls } = makeCtx();
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("schema");
    expect(calls[0]?.outcome).toBe("schema_error");
  });

  it("refuses to call once the per-receipt budget is spent", async () => {
    const { impl, seen } = scriptedFetch([() => json(200, [])]);
    const { adapter } = desearch(impl);
    const { ctx } = makeCtx({ caps: { "desearch.x_search": 1 } });
    await adapter.searchX(ctx, { query: "q q", ...window });
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("budget");
    expect(err.call).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it("refuses live mode without a key", () => {
    expect(() => new DesearchAdapter({ mode: "live" })).toThrow(/needs an API key/);
  });
});

describe("redaction", () => {
  it("never persists the API key, and leaves the rest of the response body as received", async () => {
    const { impl, seen } = scriptedFetch([
      () => json(200, { status: "success", data: [], meta: { echoed: `Bearer ${KEY}`, token: "server-token-abc" } }),
    ]);
    const adapter = new DataUniverseAdapter({
      mode: "live",
      apiKey: KEY,
      fetchImpl: impl,
    });
    const { ctx, rawStore, calls } = makeCtx();
    await adapter.onDemand(ctx, { source: "X", keywords: ["shark", "flood"], limit: 5, ...window });

    // The real request did carry the key.
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);

    const stored = JSON.stringify([...rawStore.docs.values()]);
    const recorded = JSON.stringify(calls);
    for (const text of [stored, recorded]) expect(text).not.toContain(KEY);
    const doc = [...rawStore.docs.values()][0]!;
    expect(doc.request.headers.authorization).toBe(REDACTED);
    // `keywords` must survive: only exact secret field names are scrubbed in requests.
    expect((doc.request.body as { keywords: string[] }).keywords).toEqual(["shark", "flood"]);
    // A response field that merely has a secret-sounding name is kept: only literal keys are removed.
    expect((doc.response?.body as { meta: Record<string, string> }).meta).toEqual({ echoed: `Bearer ${REDACTED}`, token: "server-token-abc" });
    expect(doc.redactions).toEqual([
      { path: "request.headers.authorization", reason: "credential header" },
      { path: "response.body.meta.echoed", reason: "contained the API key" },
    ]);
  });

  it("scrubs key and token query params, credentials in URLs, and secret body fields", () => {
    const url = redactUrl("https://user:pw@api.example/v1?api_key=abc123secret&token=t0k&query=shark&keywords=a");
    expect(url).not.toContain("abc123secret");
    expect(url).not.toContain("t0k");
    expect(url).not.toContain("pw@");
    expect(url).toContain("query=shark");
    expect(url).toContain("keywords=a");
    expect(redactBody({ api_key: "k", nested: [{ access_token: "t", text: "keep" }], keyword_mode: "all" })).toEqual({
      api_key: REDACTED,
      nested: [{ access_token: REDACTED, text: "keep" }],
      keyword_mode: "all",
    });
    expect(redactHeaders({ Authorization: "Bearer x", "X-Api-Key": "y", Accept: "application/json" })).toEqual({
      Authorization: REDACTED,
      "X-Api-Key": REDACTED,
      Accept: "application/json",
    });
  });

  it("replaces inline base64 images with their size and digest", () => {
    const out = redactBody({ url: `data:image/png;base64,${Buffer.from("hello").toString("base64")}` }) as { url: string };
    expect(out.url).toMatch(/^data:image\/png;base64,\[5 bytes omitted, sha256 2cf24dba[0-9a-f]+\]$/);
  });

  it("maps It's AI's quota and rate-limit codes onto no-retry and back-off", async () => {
    const quota = scriptedFetch([() => json(403, { status: "error", error: { code: "rich_limit:words_limit_reached", message: "Word quota exhausted." } })]);
    const itsAi = new ItsAiAdapter({ mode: "live", apiKey: KEY, fetchImpl: quota.impl, sleep: async () => {} });
    const long = "x".repeat(250);
    const { ctx } = makeCtx();
    const err = await expectAdapterError(itsAi.scoreText(ctx, long, "viral"));
    expect(err.kind).toBe("payment_required");
    expect(quota.seen).toHaveLength(1);

    const limited = scriptedFetch([
      () => json(400, { status: "error", error: { code: "validation:rate_limit", message: "slow" } }),
      () => json(200, { score: 0.42, segments: [] }),
    ]);
    const itsAi2 = new ItsAiAdapter({ mode: "live", apiKey: KEY, fetchImpl: limited.impl, sleep: async () => {} });
    const ok = await itsAi2.scoreText(makeCtx().ctx, long, "viral");
    expect(ok.data.score).toBe(0.42);
    expect(limited.seen).toHaveLength(2);
    expect((limited.seen[0]!.init.headers as Record<string, string>).authorization).toBe(`APIKey ${KEY}`);
  });
});

describe("fixture mode", () => {
  it("replays a hand-written fixture and labels the call as fixture, never live", async () => {
    const adapter = new DesearchAdapter({ mode: "fixture", scenario: "recycled-photo" });
    const { ctx } = makeCtx();
    const { posts, result } = await adapter.fetchUrls(ctx, ["https://x.com/example_viral/status/1991000000000000001"]);
    expect(posts[0]?.author).toBe("example_viral");
    expect(result.call.mode).toBe("fixture");
    expect(result.call.fixture_source).toMatch(/hand-written from .*not a recorded response/);
  });

  it("reports a missing fixture as its own outcome", async () => {
    const adapter = new DesearchAdapter({ mode: "fixture", scenario: "no-such-scenario" });
    const err = await expectAdapterError(adapter.web(makeCtx().ctx, "anything"));
    expect(err.kind).toBe("fixture_missing");
  });
});

describe("Desearch dated web index (POST /search)", () => {
  const dates = { start_date: "2025-11-20", end_date: "2026-11-19" };
  const page = (published_date: string | null, url = `https://example.org/${published_date}`) => ({ url, title: "t", published_date, highlights: ["", "a line"] });

  it("reads a real answer recorded on 2026-12-21, with a date on every page and the cost from the body", async () => {
    const adapter = new DesearchAdapter({ mode: "fixture", scenario: "recorded-2026-12-21" });
    const { results, result } = await adapter.searchIndex(makeCtx().ctx, { query: "Eiffel Tower on fire image", start_date: "2023-01-01", end_date: "2024-03-01" });
    expect(results).toHaveLength(6);
    expect(results[0]).toMatchObject({ title: "FACT CHECK: Images of Eiffel Tower on fire are AI-generated", published_date: "2024-01-30" });
    expect(results.every((r) => r.published_date !== null && r.link.startsWith("https://"))).toBe(true);
    expect(result.call).toMatchObject({ endpoint: "POST /search", cost_usd: 0.003, cost_source: "fixture", fixture_kind: "recorded" });
  });

  it("posts the query and the date window, asks for no model summary, and bills what the body reports", async () => {
    const { impl, seen } = scriptedFetch([() => json(200, { results: [page("2026-02-10")], cost_usd: 0.003, usage_count: 10 })]);
    const { result } = await desearch(impl).adapter.searchIndex(makeCtx().ctx, { query: "shark highway", ...dates });
    expect(seen[0]?.url).toBe("https://api.desearch.ai/search");
    expect(seen[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({ query: "shark highway", count: 10, mode: "balanced", summary: false, page_text: false, highlights: true, ...dates });
    expect(result.call).toMatchObject({ cost_usd: 0.003, cost_source: "body_cost_usd" });
    expect(JSON.stringify(result.call)).not.toContain(KEY);
  });

  it("keeps no date for a page outside the window or without one, and estimates the cost when none is reported", async () => {
    const { impl } = scriptedFetch([() => json(200, { results: [page("2026-11-19"), page("2026-11-20"), page(null), page("last week")], usage_count: 10 })]);
    const { results, result } = await desearch(impl).adapter.searchIndex(makeCtx().ctx, { query: "q", ...dates });
    expect(results.map((r) => r.published_date)).toEqual(["2026-11-19", null, null, null]);
    expect(results[0]?.snippet).toBe("a line");
    expect(result.call.cost_usd).toBeCloseTo(0.003, 6);
    expect(result.call.cost_source).toBe("estimate_from_list_price");
  });

  it("refuses a date that is not a day, before any request", async () => {
    const { impl, seen } = scriptedFetch([() => json(200, { results: [] })]);
    await expect(desearch(impl).adapter.searchIndex(makeCtx().ctx, { query: "q", start_date: "2026-11-20T00:00:00Z", end_date: "2026-11-21" })).rejects.toThrow(/YYYY-MM-DD/);
    expect(seen).toHaveLength(0);
  });
});

describe("recorded Chutes model list (keyless GET /v1/models, 2026-12-06)", () => {
  it("lists the default describe and drift models, with image input for describe and the prices core uses", async () => {
    const { readFile } = await import("node:fs/promises");
    const { defaultFixtureDir } = await import("../src/adapter.ts");
    const { CHUTES_PRICES_PER_M, DEFAULT_DESCRIBE_MODEL, DEFAULT_DRIFT_MODEL } = await import("../src/adapters/chutes.ts");
    const file = JSON.parse(await readFile(`${defaultFixtureDir()}chutes/recorded-2026-12-06.models.json`, "utf8"));
    expect(file._fixture_source).toMatch(/^recorded live/);
    const models: { id: string; input_modalities: string[]; pricing: { prompt: number; completion: number } }[] = file.cases[0].body.data;
    const byId = new Map(models.map((m) => [m.id, m]));
    expect(byId.get(DEFAULT_DESCRIBE_MODEL)?.input_modalities).toContain("image");
    expect(byId.has(DEFAULT_DRIFT_MODEL)).toBe(true);
    for (const [id, price] of Object.entries(CHUTES_PRICES_PER_M)) {
      expect(byId.get(id)?.pricing, id).toMatchObject({ prompt: price.input, completion: price.output });
    }
  });
});

describe("a server that echoes the API key", () => {
  // Characters that change under URL and base64 encoding, so each form is really exercised.
  const SECRET = "cpk_live+abc/def=0123456789";
  const forms = [
    SECRET,
    encodeURIComponent(SECRET),
    encodeURIComponent(SECRET).toLowerCase(),
    Buffer.from(SECRET).toString("base64"),
    Buffer.from(SECRET).toString("base64url"),
  ];
  const leaks = (text: string) => forms.filter((f) => text.includes(f));

  it("keeps the key out of the raw doc, the call record, the thrown error and its message", async () => {
    const { impl } = scriptedFetch([
      () =>
        json(
          401,
          {
            detail: `Missing or invalid API key: ${SECRET}`,
            echo_url: `https://api.example/v1?key=${encodeURIComponent(SECRET)}`,
            echo_lower: encodeURIComponent(SECRET).toLowerCase(),
            echo_b64: Buffer.from(SECRET).toString("base64"),
            [SECRET]: "key as an object key",
          },
          { "x-echo-key": SECRET, "x-echo-encoded": encodeURIComponent(SECRET) },
        ),
    ]);
    const adapter = new DesearchAdapter({ mode: "live", apiKey: SECRET, fetchImpl: impl });
    const { ctx, rawStore, calls } = makeCtx();
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));

    expect(err.kind).toBe("http");
    expect(leaks(err.message)).toEqual([]);
    expect(err.message).toContain("Missing or invalid API key: [REDACTED]");
    expect(leaks(JSON.stringify(err.call))).toEqual([]);
    expect(leaks(JSON.stringify(calls))).toEqual([]);
    const doc = [...rawStore.docs.values()][0]!;
    expect(leaks(JSON.stringify(doc))).toEqual([]);
    const paths = doc.redactions.map((r) => r.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "request.headers.authorization",
        "response.body.detail",
        "response.body.echo_url",
        "response.body.echo_lower",
        "response.body.echo_b64",
        "response.headers.x-echo-key",
        "response.headers.x-echo-encoded",
      ]),
    );
    expect(doc.redactions.find((r) => r.path === "response.body.echo_b64")?.reason).toBe("contained the API key (base64)");
  });

  it("scrubs before truncating, so a key straddling the 300-character cut leaves no prefix", async () => {
    const padding = "x".repeat(290);
    const { impl } = scriptedFetch([() => new Response(`${padding}${SECRET} trailing`, { status: 500 })]);
    const adapter = new DesearchAdapter({ mode: "live", apiKey: SECRET, fetchImpl: impl });
    const err = await expectAdapterError(adapter.web(makeCtx().ctx, "anything"));
    expect(err.message).not.toContain(SECRET.slice(0, 8));
    expect(err.call?.error).not.toContain(SECRET.slice(0, 8));
  });

  it("keeps the key out of a network error message", async () => {
    const impl = (async () => {
      throw new Error(`connect ECONNREFUSED https://api.example/?key=${SECRET}`);
    }) as typeof fetch;
    const adapter = new DesearchAdapter({ mode: "live", apiKey: SECRET, fetchImpl: impl });
    const err = await expectAdapterError(adapter.web(makeCtx().ctx, "anything"));
    expect(err.kind).toBe("network");
    expect(leaks(err.message)).toEqual([]);
  });
});

describe("step deadlines", () => {
  it("does not send, record or bill a call whose step deadline has already passed", async () => {
    const { impl, seen } = scriptedFetch([() => json(200, [])]);
    const { adapter } = desearch(impl);
    const ac = new AbortController();
    ac.abort(new Error("the trace step deadline (45000 ms) passed"));
    const { ctx, rawStore, calls } = makeCtx({ signal: ac.signal, caps: { "desearch.x_search": 1 } });
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("not_sent");
    expect(err.call).toBeNull();
    expect(err.message).toBe("not sent: the trace step deadline (45000 ms) passed");
    expect(seen).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(rawStore.docs.size).toBe(0);
    expect(ctx.budget.remaining("desearch.x_search")).toBe(1);
  });

  it("says a call cut by the step deadline was stopped, not that the server took too long", async () => {
    const { impl } = scriptedFetch([hang]);
    const { adapter } = desearch(impl, { timeoutMs: 10_000 });
    const ac = new AbortController();
    const { ctx } = makeCtx({ signal: ac.signal });
    setTimeout(() => ac.abort(new Error("the trace step deadline (20 ms) passed")), 20);
    const err = await expectAdapterError(adapter.searchX(ctx, { query: "q q", ...window }));
    expect(err.kind).toBe("timeout");
    expect(err.message).toMatch(/^stopped after \d+ ms: the trace step deadline \(20 ms\) passed$/);
  });
});

describe("fixture cost", () => {
  it("labels a replayed cost as fixture, never as reported or estimated", async () => {
    const adapter = new DesearchAdapter({ mode: "fixture", scenario: "recycled-photo" });
    const { result } = await adapter.fetchUrls(makeCtx().ctx, ["https://x.com/example_viral/status/1991000000000000001"]);
    expect(result.call.cost_source).toBe("fixture");
    expect(result.call.fixture_kind).toBe("hand_written");
  });
});

describe("HTTP/2 transport (Data Universe)", () => {
  type Server = Awaited<ReturnType<typeof http2Server>>;
  const servers: Server[] = [];
  const serve = async (answer: Parameters<typeof http2Server>[0]) => {
    const server = await http2Server(answer);
    servers.push(server);
    return server;
  };
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });
  /** The client must hang up by itself; the test server only watches. */
  const sessionsClosed = (server: Server) => vi.waitFor(() => expect(server.sessions.size).toBe(0));

  const post = {
    uri: "https://x.com/someone/status/1",
    datetime: "2026-11-02T10:00:00+00:00",
    source: "X",
    text: "shark on the highway",
    user: { username: "@someone", followers_count: 10 },
    tweet: { id: "1" },
    media: ["https://pbs.twimg.com/media/a.jpg"],
  };

  /** Sends the adapter's https connection to the local server and reports the origin it asked for. */
  const redirectTo = (server: Server) => {
    const connect = http2.connect.bind(http2);
    return vi.spyOn(http2, "connect").mockImplementation(((_origin: string) => connect(server.origin)) as typeof http2.connect);
  };

  it("sends live https calls over HTTP/2 and parses a gzipped answer into posts", async () => {
    const server = await serve((stream) => {
      stream.respond({ ":status": 200, "content-type": "application/json", "content-encoding": "gzip" });
      stream.end(gzipSync(JSON.stringify({ status: "success", data: [post] })));
    });
    const connect = redirectTo(server);
    const adapter = new DataUniverseAdapter({ mode: "live", apiKey: KEY });
    const { ctx, rawStore } = makeCtx();
    const { posts, result } = await adapter.onDemand(ctx, { source: "X", keywords: ["shark"], limit: 2, ...window });

    expect(connect).toHaveBeenCalledWith("https://constellation.api.cloud.macrocosmos.ai");
    expect(result.status).toBe(200);
    expect(posts).toMatchObject([{ id: "1", author: "someone", text: "shark on the highway", posted_at: "2026-11-02T10:00:00.000Z" }]);
    const request = server.seen[0]!;
    expect(request.headers).toMatchObject({
      ":method": "POST",
      ":path": "/sn13.v1.Sn13Service/OnDemandData",
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
    });
    expect(JSON.parse(request.body)).toMatchObject({ source: "X", keywords: ["shark"], limit: 2 });
    expect(JSON.stringify([...rawStore.docs.values()])).not.toContain(KEY);
    await sessionsClosed(server);
  });

  it("keeps an injected fetchImpl, and never opens HTTP/2 for it", async () => {
    const connect = vi.spyOn(http2, "connect");
    const { impl, seen } = scriptedFetch([() => json(200, { status: "success", data: [] })]);
    const adapter = new DataUniverseAdapter({ mode: "live", apiKey: KEY, fetchImpl: impl });
    await adapter.onDemand(makeCtx().ctx, { source: "X", keywords: ["shark"], limit: 2, ...window });
    expect(seen).toHaveLength(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it("turns a server that never answers into a timeout and hangs up", async () => {
    const server = await serve(() => {});
    redirectTo(server);
    const adapter = new DataUniverseAdapter({ mode: "live", apiKey: KEY, timeoutMs: 60 });
    const err = await expectAdapterError(adapter.onDemand(makeCtx().ctx, { source: "X", keywords: ["shark"], limit: 2, ...window }));
    expect(err.kind).toBe("timeout");
    expect(err.message).toBe("no answer within 60 ms");
    await sessionsClosed(server);
  });

  it("aborts while the body is still arriving, with the caller's reason", async () => {
    const ac = new AbortController();
    const reason = new Error("step deadline");
    const server = await serve((stream) => {
      stream.respond({ ":status": 200 });
      stream.write("partial");
      setTimeout(() => ac.abort(reason), 20);
    });
    await expect(http2Fetch(`${server.origin}/slow`, { signal: ac.signal })).rejects.toBe(reason);
    await sessionsClosed(server);
  });

  it("does not connect when the signal has already aborted", async () => {
    const connect = vi.spyOn(http2, "connect");
    const reason = new Error("too late");
    await expect(http2Fetch("https://example.invalid/", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(connect).not.toHaveBeenCalled();
  });

  it("returns error statuses, repeated headers and empty bodies like fetch does", async () => {
    const statuses = [429, 204];
    const server = await serve((stream) => {
      const status = statuses.shift()!;
      stream.respond({ ":status": status, "retry-after": "2", "set-cookie": ["a=1", "b=2"], ...(status === 429 ? { "content-encoding": "br" } : {}) });
      stream.end(status === 429 ? brotliCompressSync('{"detail":"slow down"}') : undefined);
    });
    const limited = await http2Fetch(`${server.origin}/a?b=c`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("2");
    expect(limited.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await limited.json()).toEqual({ detail: "slow down" });
    expect(server.seen[0]!.headers[":path"]).toBe("/a?b=c");
    const empty = await http2Fetch(`${server.origin}/`);
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe("");
  });

  it("rejects a response cut off mid-body, whether the stream is reset or the connection goes away", async () => {
    const cuts: ((stream: http2.ServerHttp2Stream) => void)[] = [(s) => s.destroy(new Error("reset")), (s) => s.session?.destroy()];
    const server = await serve((stream) => {
      const cut = cuts.shift()!;
      stream.respond({ ":status": 200 });
      stream.write("partial", () => setTimeout(() => cut(stream), 10));
    });
    await expect(http2Fetch(`${server.origin}/reset`)).rejects.toThrow(/NGHTTP2_INTERNAL_ERROR/);
    await expect(http2Fetch(`${server.origin}/gone`)).rejects.toThrow(/closed before the response finished/);
    await sessionsClosed(server);
  });

  it("rejects when nothing is listening", async () => {
    const server = await http2Server(() => {});
    await server.close();
    await expect(http2Fetch(`${server.origin}/`)).rejects.toThrow(/ECONNREFUSED/);
  });
});
