/**
 * Normalises page text and quotes so a verbatim quote still matches after HTML
 * stripping: curly quotes and dashes are folded, whitespace collapsed, and the
 * stray spaces that link markup leaves around punctuation are removed.
 */
export function normalizeForQuote(s: string): string {
  return s
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/ |​/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?)])/g, "$1")
    .replace(/\(\s+/g, "(")
    .trim()
    .toLowerCase();
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

/** Visible text of an HTML page, good enough for quote matching. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
}

export function containsQuote(pageText: string, quote: string): boolean {
  return normalizeForQuote(pageText).includes(normalizeForQuote(quote));
}

/**
 * The part of a cited URL that a fact-check page must contain for the citation to count:
 * an X status ID, a Reddit post ID, a Wayback timestamp, a Facebook fbid, or else the
 * longest path segment (archive.is code, Getty ID, NASA slug).
 */
export function citationId(url: string): string {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, "");
  const path = u.pathname;
  const pick = (re: RegExp): string | undefined => re.exec(path)?.[1];
  const id =
    (["x.com", "twitter.com"].includes(host) ? pick(/\/status\/(\d+)/) : undefined) ??
    (host.endsWith("reddit.com") ? pick(/\/(?:comments|gallery)\/([a-z0-9]+)/i) : undefined) ??
    (host === "web.archive.org" ? pick(/^\/web\/(\d{14})/) : undefined) ??
    u.searchParams.get("fbid") ??
    path.split("/").reduce((a, b) => (b.length > a.length ? b : a), "");
  if (!id) throw new Error(`no citation id in ${url}`);
  return id;
}
