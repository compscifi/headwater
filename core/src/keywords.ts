/**
 * Fallback query writer used when Chutes is unavailable: deterministic keyword sets
 * taken from the caption alone. Each query has 2 or 3 terms.
 */
const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its " +
    "just like me more most my no not now of on one or our out over she so some than that the their them then there these " +
    "they this those to too up us very was we were what when where which while who why will with would you your " +
    "breaking watch look wow omg rt via new today right here"
  ).split(" "),
);

export function captionKeywords(caption: string): string[] {
  const cleaned = caption
    .normalize("NFC")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@\w+/g, " ")
    .toLowerCase();
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of cleaned.split(/[^\p{L}\p{N}]+/u)) {
    if (token.length < 3 || STOPWORDS.has(token) || /^\d+$/.test(token) || seen.has(token)) continue;
    seen.add(token);
    terms.push(token);
  }
  return terms;
}

export function keywordQueries(caption: string, maxQueries = 3): string[][] {
  const terms = captionKeywords(caption);
  if (terms.length < 2) return [];
  // Longer words first (more specific); ties keep caption order.
  const ranked = terms.map((t, i) => ({ t, i })).sort((a, b) => b.t.length - a.t.length || a.i - b.i).map((x) => x.t);
  const queries: string[][] = [];
  for (let i = 0; i + 1 < ranked.length && queries.length < maxQueries; i += 3) {
    queries.push(ranked.slice(i, i + 3));
  }
  return queries;
}
