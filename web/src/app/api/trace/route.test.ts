import { describe, expect, it } from "vitest";

import { createSseParser } from "@/lib/sse";

import { POST } from "./route";

let ip = 0;
function request(body: BodyInit, contentType?: string): Request {
  ip += 1;
  const headers: Record<string, string> = { "x-forwarded-for": `192.0.2.${ip}` };
  if (contentType) headers["content-type"] = contentType;
  return new Request("http://localhost/api/trace", { method: "POST", body, headers });
}

describe("POST /api/trace", () => {
  it("streams one honest unavailable event for a valid link", async () => {
    const response = await POST(
      request(JSON.stringify({ link: "https://x.com/nasa/status/1234567890" }), "application/json"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(createSseParser()(await response.text())).toEqual([
      { type: "unavailable", reason: "The trace pipeline is not connected yet." },
    ]);
  });

  it("accepts an image upload as multipart form data", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
    const response = await POST(request(form));
    expect(response.status).toBe(200);
  });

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
