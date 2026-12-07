import { describe, expect, it } from "vitest";

import {
  MAX_UPLOAD_BYTES,
  NOT_AN_IMAGE,
  parseLink,
  parseUpload,
  sniffImageType,
} from "./trace-input";

describe("parseLink", () => {
  it.each([
    // X posts, rewritten to x.com with tracking queries dropped
    ["https://x.com/nasa/status/1234567890", "https://x.com/nasa/status/1234567890"],
    ["https://twitter.com/nasa/status/1234567890?s=20&t=abc", "https://x.com/nasa/status/1234567890"],
    ["https://mobile.twitter.com/nasa/status/1234567890", "https://x.com/nasa/status/1234567890"],
    ["https://mobile.x.com/nasa/status/1234567890", "https://x.com/nasa/status/1234567890"],
    ["https://www.x.com/nasa/status/1234567890/photo/1", "https://x.com/nasa/status/1234567890"],
    ["https://vxtwitter.com/nasa/status/1234567890", "https://x.com/nasa/status/1234567890"],
    ["https://fxtwitter.com/nasa/status/1234567890", "https://x.com/nasa/status/1234567890"],
    ["https://fixupx.com/nasa/status/1234567890", "https://x.com/nasa/status/1234567890"],
    ["https://x.com/i/web/status/1234567890", "https://x.com/i/status/1234567890"],
    ["https://x.com/i/status/1234567890", "https://x.com/i/status/1234567890"],
  ])("accepts the X post %s", (link, url) => {
    expect(parseLink(link)).toEqual({ ok: true, input: { kind: "x_post", url } });
  });

  it.each([
    [
      "https://www.reddit.com/r/pics/comments/1abc2d/some_title/?utm_source=share&utm_medium=ios_app",
      "https://www.reddit.com/r/pics/comments/1abc2d/",
    ],
    ["https://old.reddit.com/r/pics/comments/1ABC2D/", "https://www.reddit.com/r/pics/comments/1abc2d/"],
    ["https://m.reddit.com/r/pics/comments/1abc2d/", "https://www.reddit.com/r/pics/comments/1abc2d/"],
    ["https://www.reddit.com/r/pics/s/Ab3dEf9GhK", "https://www.reddit.com/r/pics/s/Ab3dEf9GhK"],
    ["https://www.reddit.com/gallery/1abc2d", "https://www.reddit.com/comments/1abc2d/"],
    ["https://www.reddit.com/comments/1abc2d", "https://www.reddit.com/comments/1abc2d/"],
    ["https://redd.it/1abc2d", "https://www.reddit.com/comments/1abc2d/"],
  ])("accepts the Reddit post %s", (link, url) => {
    expect(parseLink(link)).toEqual({ ok: true, input: { kind: "reddit_post", url } });
  });

  it.each([
    "https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg",
    "https://example.org/photos/storm.PNG",
    "https://i.redd.it/abc123def456.jpeg",
    "https://preview.redd.it/abc123.jpg?width=640&format=pjpg&auto=webp&s=0123abcd",
    "https://pbs.twimg.com/media/GabcXYZ123_-?format=jpg&name=large",
    "https://pbs.twimg.com/media/GabcXYZ123?format=webp&name=small",
    "https://pbs.twimg.com/media/GabcXYZ123.jpg",
  ])("accepts the image link %s and keeps its query", (link) => {
    expect(parseLink(link)).toEqual({ ok: true, input: { kind: "image_url", url: link } });
  });

  it("trims whitespace and drops the fragment", () => {
    expect(parseLink("  https://x.com/nasa/status/1234567890#reply  ")).toEqual({
      ok: true,
      input: { kind: "x_post", url: "https://x.com/nasa/status/1234567890" },
    });
  });

  it.each([
    ["", "Paste a post link or an image link."],
    ["not a url", "Paste a link to an X post"],
    ["https://x.com/nasa", "Paste a link to an X post"],
    ["https://x.com/nasa/status/123abc", "Paste a link to an X post"],
    ["https://www.reddit.com/r/pics/", "Paste a link to an X post"],
    ["https://example.org/article", "Paste a link to an X post"],
    ["https://pbs.twimg.com/media/GabcXYZ123", "Paste a link to an X post"],
    ["https://pbs.twimg.com/media/GabcXYZ123?format=svg", "Paste a link to an X post"],
    ["ftp://example.org/a.jpg", "Only https links can be traced."],
    ["javascript:alert(1)", "Only https links can be traced."],
    ["http://example.org/a.jpg", "Only https links can be traced."],
    ["https://user:pw@example.org/a.jpg", "Links with a username or password are not accepted."],
    ["https://example.org:8443/a.jpg", "Links with a port number are not accepted."],
  ])("rejects %j", (link, message) => {
    const result = parseLink(link);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(message);
  });

  it.each([
    "https://localhost/a.jpg",
    "https://localhost./a.jpg",
    "https://dev.localhost/a.jpg",
    "https://127.0.0.1/a.png",
    "https://127.8.9.10/a.png",
    "https://2130706433/a.png", // 127.0.0.1 as one decimal number
    "https://0x7f.1/a.png", // 127.0.0.1 in hex shorthand
    "https://10.0.0.5/a.png",
    "https://172.16.0.1/a.png",
    "https://172.31.255.255/a.png",
    "https://192.168.1.1/a.png",
    "https://169.254.169.254/latest/a.png", // cloud metadata
    "https://100.64.0.1/a.png", // CGNAT
    "https://8.8.8.8/a.png", // public, but no real image link uses an IP literal
    "https://[::1]/a.png",
    "https://[fc00::1]/a.png",
    "https://[fd12:3456::1]/a.png",
    "https://[::ffff:127.0.0.1]/a.png",
    "https://printer.local/a.png",
    "https://metadata.google.internal/a.png",
    "https://router.home.arpa/a.png",
    "https://intranet/a.png",
  ])("rejects the local or IP-literal address %s", (link) => {
    expect(parseLink(link)).toEqual({
      ok: false,
      error: "Links to an IP address or a local network name are not accepted.",
    });
  });

  it("rejects non-strings and overlong links", () => {
    expect(parseLink(42).ok).toBe(false);
    expect(parseLink(`https://example.org/${"a".repeat(2100)}.jpg`).ok).toBe(false);
  });
});

describe("parseUpload", () => {
  it("accepts a small JPEG", () => {
    expect(parseUpload({ name: "photo.jpg", type: "image/jpeg", size: 120_000 })).toEqual({
      ok: true,
      input: { kind: "image_upload", name: "photo.jpg", type: "image/jpeg", size: 120_000 },
    });
  });

  it("rejects other file types", () => {
    const result = parseUpload({ name: "clip.mp4", type: "video/mp4", size: 1000 });
    expect(result).toEqual({ ok: false, error: NOT_AN_IMAGE });
  });

  it("rejects empty and oversized files", () => {
    expect(parseUpload({ name: "a.png", type: "", size: 0 })).toEqual({
      ok: false,
      error: "The file is empty.",
    });
    expect(parseUpload({ name: "a.png", type: "image/png", size: MAX_UPLOAD_BYTES + 1 })).toEqual({
      ok: false,
      error: "Images up to 4 MB can be uploaded.",
    });
  });
});

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? Array.from(part, (c) => c.charCodeAt(0)) : part)));

describe("sniffImageType", () => {
  it.each([
    ["JPEG", bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), "image/jpeg"],
    ["PNG", bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]), "image/png"],
    ["GIF87a", bytes("GIF87a", [1, 0]), "image/gif"],
    ["GIF89a", bytes("GIF89a", [1, 0]), "image/gif"],
    ["WebP", bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 "), "image/webp"],
  ])("reads %s", (_name, header, type) => {
    expect(sniffImageType(header)).toBe(type);
  });

  it.each([
    ["plain text", bytes("hello, world")],
    ["SVG", bytes("<svg xmlns=")],
    ["a RIFF file that is not WebP", bytes("RIFF", [0x24, 0, 0, 0], "WAVEfmt ")],
    ["HEIC", bytes([0, 0, 0, 0x18], "ftypheic")],
    ["a truncated PNG signature", bytes([0x89], "PNG")],
    ["nothing", new Uint8Array()],
  ])("rejects %s", (_name, header) => {
    expect(sniffImageType(header)).toBeNull();
  });
});

describe("generic MIME types", () => {
  const file = (type: string) => ({ name: "photo.webp", type, size: 1000 });

  it("the browser check lets an unnamed type through so the server can read the bytes", () => {
    expect(parseUpload(file("application/octet-stream"), { allowGenericType: true }).ok).toBe(true);
    expect(parseUpload(file(""), { allowGenericType: true }).ok).toBe(true);
    expect(parseUpload(file("image/svg+xml"), { allowGenericType: true }).ok).toBe(false);
  });

  it("the server check gets no such leeway", () => {
    expect(parseUpload(file("application/octet-stream")).ok).toBe(false);
    expect(parseUpload(file("")).ok).toBe(false);
  });
});
