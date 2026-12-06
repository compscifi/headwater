import { describe, expect, it } from "vitest";

import { MAX_UPLOAD_BYTES, parseLink, parseUpload } from "./trace-input";

describe("parseLink", () => {
  it.each([
    ["https://x.com/nasa/status/1234567890", "x_post"],
    ["https://twitter.com/nasa/status/1234567890?s=20", "x_post"],
    ["https://mobile.twitter.com/nasa/status/1234567890", "x_post"],
    ["https://www.reddit.com/r/pics/comments/1abc2d/some_title/", "reddit_post"],
    ["https://old.reddit.com/r/pics/comments/1abc2d/", "reddit_post"],
    ["https://redd.it/1abc2d", "reddit_post"],
    ["https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg", "image_url"],
    ["https://example.org/photos/storm.PNG", "image_url"],
  ])("classifies %s as %s", (link, kind) => {
    const result = parseLink(link);
    expect(result).toMatchObject({ ok: true, input: { kind } });
  });

  it("trims whitespace and drops the fragment", () => {
    const result = parseLink("  https://x.com/nasa/status/1234567890#reply  ");
    expect(result).toEqual({
      ok: true,
      input: { kind: "x_post", url: "https://x.com/nasa/status/1234567890" },
    });
  });

  it.each([
    ["", "Paste a post link or an image link."],
    ["not a url", "Paste a link to an X post"],
    ["https://x.com/nasa", "Paste a link to an X post"],
    ["https://www.reddit.com/r/pics/", "Paste a link to an X post"],
    ["https://example.org/article", "Paste a link to an X post"],
    ["ftp://example.org/a.jpg", "Only web links (https) can be traced."],
    ["javascript:alert(1)", "Only web links (https) can be traced."],
    ["https://user:pw@example.org/a.jpg", "Links with a username or password are not accepted."],
  ])("rejects %j", (link, message) => {
    const result = parseLink(link);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(message);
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
    expect(result).toEqual({ ok: false, error: "Upload a JPEG, PNG, WebP or GIF image." });
  });

  it("rejects empty and oversized files", () => {
    expect(parseUpload({ name: "a.png", type: "image/png", size: 0 })).toEqual({
      ok: false,
      error: "The file is empty.",
    });
    expect(parseUpload({ name: "a.png", type: "image/png", size: MAX_UPLOAD_BYTES + 1 })).toEqual({
      ok: false,
      error: "Images up to 4 MB can be uploaded.",
    });
  });
});
