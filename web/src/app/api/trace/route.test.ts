import { describe, expect, it } from "vitest";

import { createSseParser } from "@/lib/sse";

import { POST } from "./route";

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
  it("streams one honest unavailable event for a valid link", async () => {
    const response = await POST(request(validLink(), "application/json"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(createSseParser()(await response.text())).toEqual([
      { type: "unavailable", reason: "The trace pipeline is not connected yet." },
    ]);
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

  it("counts only valid requests toward the rate limit", async () => {
    const from = "198.51.100.7";
    for (let i = 0; i < 12; i += 1) {
      const typo = await POST(request(JSON.stringify({ link: "https://x.com/nasa" }), "application/json", from));
      expect(typo.status).toBe(400);
    }
    for (let i = 0; i < 10; i += 1) {
      const ok = await POST(request(validLink(), "application/json", from));
      expect(ok.status).toBe(200);
      await ok.text();
    }
    const limited = await POST(request(validLink(), "application/json", from));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("600");
    expect((await limited.json()).error).toBe(
      "Too many traces from this address. Try again in 10 minutes.",
    );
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
