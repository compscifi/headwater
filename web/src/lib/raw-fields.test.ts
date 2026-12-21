import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { fieldMapFor, highlightRaw, lineRuns, renderLines } from "./raw-fields";

type FixtureCase = { match: Record<string, unknown>; body: unknown };

/** The body of the first case in a stored fixture (core/fixtures), or the one whose match includes `where`. */
function fixtureBody(file: string, where?: (c: FixtureCase) => boolean): unknown {
  const url = new URL(`../../../core/fixtures/${file}`, import.meta.url);
  const { cases } = JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as { cases: FixtureCase[] };
  return (where ? cases.find(where) : cases[0])!.body;
}

const textOf = (lines: { text: string }[], at: number[]) => at.map((i) => lines[i]!.text.trim());

describe("renderLines", () => {
  it("matches JSON.stringify with two-space indent, line for line", () => {
    const value = { a: [1, { b: "x", c: null }, [], {}], d: "e\"f", g: true };
    expect(renderLines(value).map((l) => l.text).join("\n")).toBe(JSON.stringify(value, null, 2));
    expect(renderLines([]).map((l) => l.text)).toEqual(["[]"]);
  });

  it("records the path of every value line and none for brackets", () => {
    const lines = renderLines({ user: { name: "n" }, tags: ["a"] });
    expect(lines.map((l) => l.path?.join("."))).toEqual([undefined, undefined, "user.name", undefined, undefined, "tags.0", undefined, undefined]);
  });
});

describe("highlightRaw: Desearch /twitter", () => {
  const body = fixtureBody("desearch/demo-eiffel.twitter.json", (c) => (c.match as { start_date?: string }).start_date === "2026-11-19T14:05:00Z");
  const first = (body as { id: string; text: string; created_at: string; user: { username: string } }[]).find((t) => t.user.username === "example_newsdesk")!;

  it("marks the quoted text, handle and date of the one post and nothing else", () => {
    const view = highlightRaw(body, "GET /twitter", { strings: [first.text, first.user.username], when: "20 Nov 2026, 09:00 UTC" });
    expect(view.mapped).toBe(true);
    const marked = textOf(view.lines, view.highlights.map((h) => h.line));
    expect(marked).toHaveLength(3);
    expect(marked.some((t) => t.startsWith('"text":'))).toBe(true);
    expect(marked.some((t) => t.startsWith('"created_at": "2026-11-20T09:00:00+00:00"'))).toBe(true);
    expect(marked.some((t) => t.startsWith('"username": "example_newsdesk"'))).toBe(true);
  });

  it("underlines exactly the value, between its quotes", () => {
    const view = highlightRaw(body, "GET /twitter", { strings: [first.user.username] });
    const hit = view.highlights[0]!;
    const [start, end] = hit.ranges[0]!;
    expect(view.lines[hit.line]!.text.slice(start, end)).toBe("example_newsdesk");
  });

  it("does not light a post's date when nothing else in that post is quoted", () => {
    const view = highlightRaw(body, "GET /twitter", { strings: [], when: "20 Nov 2026, 09:00 UTC" });
    expect(view.highlights).toEqual([]);
  });

  it("does not light a different post that shares the quoted date", () => {
    const view = highlightRaw(body, "GET /twitter", { strings: ["example_reposter"], when: "20 Nov 2026, 09:00 UTC" });
    const marked = textOf(view.lines, view.highlights.map((h) => h.line));
    expect(marked).toEqual(['"username": "example_reposter",']);
  });
});

describe("highlightRaw: other endpoints", () => {
  it("finds a post by its media address in /twitter/urls", () => {
    const body = fixtureBody("desearch/demo-eiffel.twitter-urls.json");
    const media = (body as { media: { media_url: string }[] }[])[0]!.media[0]!.media_url;
    const view = highlightRaw(body, "GET /twitter/urls", { strings: [media] });
    expect(textOf(view.lines, view.highlights.map((h) => h.line))).toEqual([`"media_url": "${media}",`]);
  });

  it("walks tweets.* for /twitter/user/posts", () => {
    const body = fixtureBody("desearch/demo-eiffel.twitter-user-posts.json") as { tweets: { text: string }[] };
    const view = highlightRaw(body, "GET /twitter/user/posts", { strings: [body.tweets[1]!.text] });
    expect(view.highlights).toHaveLength(1);
  });

  it("reads a web result's link", () => {
    const body = fixtureBody("desearch/demo-eiffel.web.json", (c) => (c.body as { data: unknown[] }).data.length > 0);
    const view = highlightRaw(body, "GET /web", { strings: ["https://factcheck.example.org/eiffel-tower-lightning"] });
    expect(view.highlights).toHaveLength(1);
  });

  it("reads a Reddit post, with the handle in any case", () => {
    const body = fixtureBody("desearch/recycled-photo.reddit-post.json");
    const view = highlightRaw(body, "GET /desearch/reddit/post/{id}", { strings: ["Example_Viral_Redditor"], when: "20 Nov 2026, 14:05 UTC" });
    expect(textOf(view.lines, view.highlights.map((h) => h.line))).toEqual(['"author": "example_viral_redditor",', '"createdAt": "2026-11-20T14:05:00.000Z",']);
  });

  it("reads Data Universe, where the handle carries an @", () => {
    const body = fixtureBody("data-universe/demo-eiffel.on-demand-x.json");
    const view = highlightRaw(body, "POST /sn13.v1.Sn13Service/OnDemandData", { strings: ["example_mirror", "Lightning on the Eiffel Tower after the storm. Unreal."], when: "30 Oct 2026, 07:45 UTC" });
    expect(textOf(view.lines, view.highlights.map((h) => h.line)).map((t) => t.split(":")[0])).toEqual(['"datetime"', '"text"', '"username"']);
  });

  it("marks one post of several by the same account with the same words", () => {
    const post = (n: number) => ({ datetime: `2026-09-0${n}T22:15:00Z`, text: "$TAO daily snapshot.", user: { username: "someone" }, media: [`https://pbs.twimg.com/media/${n}.jpg`] });
    const view = highlightRaw({ data: [post(1), post(2), post(3)] }, "POST /sn13.v1.Sn13Service/OnDemandData", {
      strings: ["$TAO daily snapshot.", "someone", "https://pbs.twimg.com/media/2.jpg"],
      when: "2 Sept 2026, 22:15 UTC",
    });
    expect(new Set(view.highlights.map((h) => view.lines[h.line]!.path?.[1]))).toEqual(new Set(["1"]));
    expect(view.highlights.length).toBeGreaterThanOrEqual(3);
  });

  it("finds words a model wrote inside its JSON reply, in the escaped form it is stored in", () => {
    const body = fixtureBody("chutes/demo-eiffel.drift.json");
    const view = highlightRaw(body, "POST /v1/chat/completions", { strings: ["not from this week"] });
    expect(view.highlights).toHaveLength(1);
    const { line, ranges } = view.highlights[0]!;
    const [start, end] = ranges[0]!;
    expect(view.lines[line]!.text.slice(start, end)).toBe("not from this week");
  });

  it("underlines escaped quotes the way they are written", () => {
    const body = { choices: [{ message: { content: JSON.stringify({ quotes: [{ text: 'he said "stop"' }] }) } }] };
    const view = highlightRaw(body, "POST /v1/chat/completions", { strings: ['he said "stop"'] });
    const { line, ranges } = view.highlights[0]!;
    const [start, end] = ranges[0]!;
    expect(view.lines[line]!.text.slice(start, end)).toBe('he said \\\\\\"stop\\\\\\"');
  });
});

describe("highlightRaw: without a mapping or a match", () => {
  it("returns the lines unhighlighted and says the endpoint has no map", () => {
    const view = highlightRaw({ score: 0.08 }, "POST /api/v2/text", { strings: ["0.08"] });
    expect(view.mapped).toBe(false);
    expect(view.highlights).toEqual([]);
    expect(view.lines).toHaveLength(3);
    expect(fieldMapFor("POST /api/v2/text")).toBeNull();
  });

  it("is mapped but empty when the row quotes nothing from the response", () => {
    const body = fixtureBody("desearch/demo-eiffel.twitter.json");
    const view = highlightRaw(body, "GET /twitter", { strings: [] });
    expect(view.mapped).toBe(true);
    expect(view.highlights).toEqual([]);
  });
});

describe("lineRuns", () => {
  it("joins neighbouring lines", () => {
    expect(lineRuns([{ line: 3, ranges: [] }, { line: 4, ranges: [] }, { line: 9, ranges: [] }])).toEqual([[3, 4], [9, 9]]);
  });
});
