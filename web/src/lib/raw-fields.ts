import { formatWhen } from "./receipt-list";

/**
 * Which fields of a stored subnet response a receipt row quotes, so the raw-call sheet can open on them.
 * The field maps follow the response shapes in core/fixtures (Desearch's OpenAPI types, Data Universe's
 * OnDemandData and the OpenAI-style chat completion Chutes returns). They only name where to look; a line is
 * highlighted when its value really equals what the row quoted.
 */

/** How a field's value is compared with what the row quoted. */
type Kind =
  /** A post's words: equal, or the row quoted a long stretch of it. */
  | "text"
  /** A handle: equal ignoring a leading "@" and case. */
  | "person"
  /** A link or media address: equal. */
  | "url"
  /** A timestamp: the row prints it with `formatWhen`, so compare that. */
  | "date"
  /** A string that carries our own JSON (a model's reply): holds the quoted words somewhere inside. */
  | "embedded";

type Field = { path: string; kind: Kind };
type FieldMap = {
  /** Where one post sits: "*" is any array index. "" is the document itself. */
  items: string;
  fields: readonly Field[];
};

const TWEET: readonly Field[] = [
  { path: "text", kind: "text" },
  { path: "created_at", kind: "date" },
  { path: "user.username", kind: "person" },
  { path: "url", kind: "url" },
  { path: "media.*.media_url", kind: "url" },
];

const FIELD_MAPS: Record<string, FieldMap> = {
  "GET /twitter": { items: "*", fields: TWEET },
  "GET /twitter/urls": { items: "*", fields: TWEET },
  "GET /twitter/user/posts": { items: "tweets.*", fields: TWEET },
  "GET /web": {
    items: "data.*",
    fields: [
      { path: "title", kind: "text" },
      { path: "snippet", kind: "text" },
      { path: "link", kind: "url" },
    ],
  },
  "POST /search": {
    items: "results.*",
    fields: [
      { path: "title", kind: "text" },
      { path: "url", kind: "url" },
    ],
  },
  "GET /desearch/reddit/post/{id}": {
    items: "",
    fields: [
      { path: "title", kind: "text" },
      { path: "text", kind: "text" },
      { path: "author", kind: "person" },
      { path: "createdAt", kind: "date" },
      { path: "url", kind: "url" },
      { path: "linkUrl", kind: "url" },
    ],
  },
  "POST /sn13.v1.Sn13Service/OnDemandData": {
    items: "data.*",
    fields: [
      { path: "text", kind: "text" },
      { path: "datetime", kind: "date" },
      { path: "user.username", kind: "person" },
      { path: "uri", kind: "url" },
      { path: "media.*", kind: "url" },
    ],
  },
  "POST /v1/chat/completions": {
    items: "choices.*",
    fields: [{ path: "message.content", kind: "embedded" }],
  },
};

/** The map for a call's endpoint, or null where none is written yet. */
export function fieldMapFor(endpoint: string): FieldMap | null {
  return FIELD_MAPS[endpoint] ?? null;
}

/** What a receipt row says it took from the call. Empty where the row quotes nothing (a search window, say). */
export type Quoted = {
  strings: readonly string[];
  /** The row's timestamp as printed, "2 Feb 2026, 18:20 UTC". */
  when?: string | null;
};

export type RawLine = { text: string; path: string[] | null };
/** Character ranges (end exclusive) to underline on one line. */
export type Highlight = { line: number; ranges: [number, number][] };

/** Pretty-prints like `JSON.stringify(value, null, 2)`, remembering which value each line holds. */
export function renderLines(value: unknown): RawLine[] {
  const lines: RawLine[] = [];
  const walk = (v: unknown, path: string[], indent: string, prefix: string, suffix: string): void => {
    const scalar = (text: string): void => {
      lines.push({ text: `${indent}${prefix}${text}${suffix}`, path });
    };
    if (Array.isArray(v)) {
      if (v.length === 0) {
        scalar("[]");
        return;
      }
      lines.push({ text: `${indent}${prefix}[`, path: null });
      v.forEach((item, i) => walk(item, [...path, String(i)], `${indent}  `, "", i < v.length - 1 ? "," : ""));
      lines.push({ text: `${indent}]${suffix}`, path: null });
    } else if (v !== null && typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
      if (entries.length === 0) {
        scalar("{}");
        return;
      }
      lines.push({ text: `${indent}${prefix}{`, path: null });
      entries.forEach(([k, x], i) => walk(x, [...path, k], `${indent}  `, `${JSON.stringify(k)}: `, i < entries.length - 1 ? "," : ""));
      lines.push({ text: `${indent}}${suffix}`, path: null });
    } else {
      scalar(JSON.stringify(v) ?? "null");
    }
  };
  walk(value, [], "", "", "");
  return lines;
}

const matches = (pattern: string[], path: string[]): boolean => pattern.length === path.length && pattern.every((p, i) => p === "*" || p === path[i]);
const split = (p: string): string[] => (p === "" ? [] : p.split("."));

const handle = (s: string) => s.replace(/^@/, "").toLowerCase();
/** A string as it sits inside a JSON string that is itself inside a JSON string. */
const escaped = (s: string) => JSON.stringify(s).slice(1, -1);

/** Where in a line's text the quoted words appear, for fields that carry JSON. */
function embeddedRanges(line: string, quotes: readonly string[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const q of quotes) {
    if (q.length < 3) continue;
    for (const needle of [escaped(escaped(q)), escaped(q), q]) {
      const at = line.indexOf(needle);
      if (at >= 0) {
        ranges.push([at, at + needle.length]);
        break;
      }
    }
  }
  return ranges;
}

function valueRanges(line: string, value: string, kind: Kind, quoted: Quoted): [number, number][] | null {
  const words = quoted.strings;
  if (kind === "embedded") {
    const ranges = embeddedRanges(line, words);
    return ranges.length > 0 ? ranges : null;
  }
  const hit =
    kind === "date"
      ? Boolean(quoted.when) && formatWhen(value) === quoted.when
      : kind === "person"
        ? words.some((w) => handle(w) === handle(value))
        : kind === "url"
          ? words.includes(value)
          : words.some((w) => w === value || (w.length >= 12 && value.includes(w)));
  if (!hit) return null;
  // Underline the value between its quotes, as it is written on the line.
  const written = JSON.stringify(value);
  const at = line.lastIndexOf(written);
  return at >= 0 ? [[at + 1, at + written.length - 1]] : null;
}

export type RawView = {
  lines: RawLine[];
  highlights: Highlight[];
  /** Whether a field map exists for this endpoint. */
  mapped: boolean;
};

/**
 * Lays out a response body line by line and finds the lines this row quotes. A post only counts when one of its
 * words, handle or addresses matches, so a date shared by two posts never lights up the wrong one. A row quotes one
 * post, so of several by the same account only the closest match counts.
 */
export function highlightRaw(body: unknown, endpoint: string, quoted: Quoted): RawView {
  const lines = renderLines(body);
  const map = fieldMapFor(endpoint);
  if (!map) return { lines, highlights: [], mapped: false };
  const itemPattern = split(map.items);
  const fieldPatterns = map.fields.map((f) => ({ ...f, pattern: split(f.path) }));
  const found = new Map<number, [number, number][]>();
  const perItem = new Map<string, { anchored: boolean; hits: Map<number, [number, number][]>; dates: Map<number, [number, number][]> }>();
  lines.forEach((line, index) => {
    if (!line.path || line.path.length < itemPattern.length) return;
    const itemPath = line.path.slice(0, itemPattern.length);
    if (!matches(itemPattern, itemPath)) return;
    const rest = line.path.slice(itemPattern.length);
    const field = fieldPatterns.find((f) => matches(f.pattern, rest));
    if (!field) return;
    let value: unknown;
    try {
      value = JSON.parse(line.text.replace(/^\s*(?:"(?:[^"\\]|\\.)*":\s*)?/, "").replace(/,$/, ""));
    } catch {
      return;
    }
    if (typeof value !== "string") return;
    const ranges = valueRanges(line.text, value, field.kind, quoted);
    if (!ranges) return;
    const key = itemPath.join(".");
    const item = perItem.get(key) ?? { anchored: false, hits: new Map(), dates: new Map() };
    (field.kind === "date" ? item.dates : item.hits).set(index, ranges);
    if (field.kind !== "date") item.anchored = true;
    perItem.set(key, item);
  });
  const score = (item: { hits: Map<number, unknown>; dates: Map<number, unknown> }) => item.hits.size + item.dates.size;
  const anchored = [...perItem.values()].filter((item) => item.anchored);
  const best = Math.max(0, ...anchored.map(score));
  for (const item of anchored) {
    if (score(item) < best) continue;
    for (const [i, r] of [...item.hits, ...item.dates]) found.set(i, r);
  }
  const highlights = [...found].sort(([a], [b]) => a - b).map(([line, ranges]) => ({ line, ranges }));
  return { lines, highlights, mapped: true };
}

/** Over this many bytes of JSON the sheet shows plain text, because per-line spans would make the page heavy. */
export const HIGHLIGHT_CAP_BYTES = 200 * 1024;

/** Contiguous runs of highlighted lines, first to last line, for scrolling to the first and for tests. */
export function lineRuns(highlights: readonly Highlight[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const { line } of highlights) {
    const last = runs[runs.length - 1];
    if (last && last[1] === line - 1) last[1] = line;
    else runs.push([line, line]);
  }
  return runs;
}
