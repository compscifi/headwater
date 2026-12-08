import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Receipt } from "@headwater/core";

import { createSseParser } from "@/lib/sse";
import { SAMPLE_ONLY_REASON } from "@/server/plan";

import { POST, TRACE_LIMITS } from "./route";

let ip = 0;
function request(body: BodyInit, contentType?: string, from = `192.0.2.${++ip}`): Request {
  const headers: Record<string, string> = { "x-forwarded-for": from };
  if (contentType) headers["content-type"] = contentType;
  return new Request("http://localhost/api/trace", { method: "POST", body, headers });
}

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d];

function upload(bytes: Uint8Array<ArrayBuffer> | string, type: string): FormData {
  const form = new FormData();
  form.append("file", new File([bytes], "a.png", { type }));
  return form;
}

const validLink = () => JSON.stringify({ link: "https://x.com/nasa/status/1234567890" });

describe("POST /api/trace", () => {
  it("says plainly that a pasted link needs live keys, and calls no subnet", async () => {
    const response = await POST(request(validLink(), "application/json"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(createSseParser()(await response.text())).toEqual([{ type: "unavailable", reason: SAMPLE_ONLY_REASON }]);
  });

  it("runs an example from its id and streams a receipt, with the example's link kept on the server", async () => {
    const response = await POST(request(JSON.stringify({ chip: "demo-fresh" }), "application/json"));
    const events = createSseParser()(await response.text());
    expect(events[0]).toMatchObject({ type: "receipt_started", source: "sample" });
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    expect(done?.type === "done" && done.receipt?.headwater.state).toBe("none_found");
  });

  it("does not run a live example on a sample deployment, and refuses an unknown example", async () => {
    const live = await POST(request(JSON.stringify({ chip: "edinburgh-castle-argentine-flags-2026" }), "application/json"));
    expect(createSseParser()(await live.text())).toMatchObject([{ type: "unavailable", reason: expect.stringContaining("live subnet keys") }]);
    const unknown = await POST(request(JSON.stringify({ chip: "nope" }), "application/json"));
    expect(createSseParser()(await unknown.text())).toMatchObject([{ type: "unavailable" }]);
  });

  it("accepts an image upload whose bytes are a PNG", async () => {
    const response = await POST(request(upload(new Uint8Array(PNG_HEADER), "image/png")));
    expect(response.status).toBe(200);
  });

  it("trusts the bytes, not the declared type", async () => {
    const jpegNamedPng = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
    expect((await POST(request(upload(jpegNamedPng, "image/png")))).status).toBe(200);

    const textAsPng = await POST(request(upload("just some text", "image/png")));
    expect(textAsPng.status).toBe(400);
    expect((await textAsPng.json()).error).toBe("That file is not a JPEG, PNG, WebP or GIF image.");

    const svg = await POST(request(upload("<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml")));
    expect(svg.status).toBe(400);
  });

  it("rejects the cloud metadata address as an image link", async () => {
    const response = await POST(
      request(JSON.stringify({ link: "https://169.254.169.254/latest/a.png" }), "application/json"),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("IP address");
  });

  it("counts only valid requests toward the rate limit, and gives sample replays their own high cap", async () => {
    expect(TRACE_LIMITS.live.limit).toBe(10);
    expect(TRACE_LIMITS.sample.limit).toBeGreaterThanOrEqual(100);
    const from = "198.51.100.7";
    const chipBody = JSON.stringify({ chip: "demo-fresh" });
    for (let i = 0; i < 12; i += 1) {
      const typo = await POST(request(JSON.stringify({ link: "https://x.com/nasa" }), "application/json", from));
      expect(typo.status).toBe(400);
    }
    for (let i = 0; i < TRACE_LIMITS.sample.limit; i += 1) {
      const ok = await POST(request(chipBody, "application/json", from));
      expect(ok.status).toBe(200);
      await ok.text();
    }
    const limited = await POST(request(chipBody, "application/json", from));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(590);
    expect((await limited.json()).error).toBe(
      "Too many traces from this address. Try again in 10 minutes.",
    );
  });

  it("keys the rate limit on Vercel's client address, not on a forged x-forwarded-for", async () => {
    const chipBody = JSON.stringify({ chip: "demo-fresh" });
    const headers = (forged: string) => ({ "x-vercel-forwarded-for": "203.0.113.77", "x-forwarded-for": forged, "content-type": "application/json" });
    for (let i = 0; i < TRACE_LIMITS.sample.limit; i += 1) {
      const ok = await POST(new Request("http://localhost/api/trace", { method: "POST", body: chipBody, headers: headers(`10.9.${i >> 8}.${i & 255}`) }));
      await ok.text();
    }
    const limited = await POST(new Request("http://localhost/api/trace", { method: "POST", body: chipBody, headers: headers("10.9.9.200") }));
    expect(limited.status).toBe(429);
  });

  it("never lets sample replays use up the live allowance", async () => {
    const from = "198.51.100.9";
    for (let i = 0; i < 15; i += 1) {
      const ok = await POST(request(JSON.stringify({ chip: "demo-fresh" }), "application/json", from));
      expect(ok.status).toBe(200);
      await ok.text();
    }
    vi.stubEnv("DESEARCH_API_KEY", "dsk_test_key_123456");
    vi.stubEnv("MACROCOSMOS_API_KEY", "mc_test_key_123456");
    vi.stubEnv("CHUTES_API_KEY", "cpk_test_key_123456");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    try {
      const live = await POST(request(validLink(), "application/json", from));
      expect(live.status).toBe(200);
      expect(createSseParser()(await live.text())[0]).toMatchObject({ type: "receipt_started", source: "live" });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it("rejects an unrecognised link with a 400 and a plain message", async () => {
    const response = await POST(
      request(JSON.stringify({ link: "https://example.org/article" }), "application/json"),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Paste a link to an X post");
  });

  it("rejects malformed JSON and unknown content types", async () => {
    expect((await POST(request("{", "application/json"))).status).toBe(400);
    expect((await POST(request("link=x", "text/plain"))).status).toBe(400);
  });
});

describe("POST /api/trace: private addresses (core H2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    "https://[::ffff:127.0.0.1]/a.jpg",
    "https://localhost/a.png",
    "https://127.0.0.1/a.jpg",
    "https://2130706433/a.jpg",
    "https://10.0.0.5/a.jpg",
    "https://metadata.internal/a.jpg",
  ])("refuses the pasted link %s before anything is fetched, with or without keys", async (link) => {
    const body = JSON.stringify({ link });
    expect((await POST(request(body, "application/json"))).status).toBe(400);
    vi.stubEnv("DESEARCH_API_KEY", "dsk_test_key_123456");
    vi.stubEnv("MACROCOSMOS_API_KEY", "mc_test_key_123456");
    vi.stubEnv("CHUTES_API_KEY", "cpk_test_key_123456");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect((await POST(request(body, "application/json"))).status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("never fetches a loopback media URL that a subnet response names, in a live run through the route", async () => {
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.end("INTERNAL-SECRET");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      vi.stubEnv("DESEARCH_API_KEY", "dsk_test_key_123456");
      vi.stubEnv("MACROCOSMOS_API_KEY", "mc_test_key_123456");
      vi.stubEnv("CHUTES_API_KEY", "cpk_test_key_123456");

      const describeBody = JSON.parse(
        readFileSync(new URL("../../../../../core/fixtures/chutes/demo-eiffel.describe.json", import.meta.url), "utf8"),
      ).cases[0].body;
      const tweets = [`http://[::ffff:127.0.0.1]:${port}/b`, `http://localhost.:${port}/`].map((mediaUrl, i) => ({
        id: `19890000000000000${i}`,
        text: "lightning eiffel tower",
        created_at: `2026-11-30T1${i}:00:00+00:00`,
        url: `https://x.com/example_poster_${i}/status/19890000000000000${i}`,
        user: { id: `u_${i}`, username: `example_poster_${i}`, name: "Example poster", followers_count: 10 },
        media: [{ media_url: mediaUrl, type: "photo" }],
      }));
      const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url = new URL(String(input));
          if (url.hostname === "llm.chutes.ai") return reply(describeBody);
          if (url.hostname === "api.desearch.ai") return reply(url.pathname === "/twitter" ? tweets : url.pathname === "/web" ? { data: [] } : []);
          return reply({ status: "success", data: [], meta: {} });
        }),
      );

      const form = new FormData();
      form.append("file", new File([new Uint8Array(readFileSync(new URL("../../../../../core/fixtures/demo-images/lighthouse.jpg", import.meta.url)))], "viral.jpg", { type: "image/jpeg" }));
      const response = await POST(request(form));
      const events = createSseParser()(await response.text());
      expect(events[0]).toMatchObject({ type: "receipt_started", source: "live" });
      const done = events.at(-1);
      const receipt = (done?.type === "done" ? done.receipt : undefined) as Receipt;
      expect(receipt.mode).toBe("live");
      expect(receipt.copies).toHaveLength(2);
      for (const copy of receipt.copies) {
        expect(copy.state).toBe("not_checked");
        expect(copy.reason).toMatch(/refusing to fetch a private address/);
      }
      expect(receipt.headwater.state).not.toBe("result");
      expect(hits).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 30_000);
});
