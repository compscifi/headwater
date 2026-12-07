/**
 * Exact quote verification. A model's quote is shown only if it appears verbatim in the
 * source text after this normalization, and nothing fuzzier:
 *
 * 1. Unicode NFC.
 * 2. Curly and prime quotes become straight: ‘ ’ ‚ ‛ ′ → '   “ ” „ ‟ ″ → "
 * 3. Every run of whitespace (including newlines and NBSP) becomes one space; ends trimmed.
 *
 * Case, punctuation, dashes and diacritics are left alone. Quotes shorter than
 * MIN_QUOTE_LENGTH normalized characters are rejected because they prove nothing.
 */
export const MIN_QUOTE_LENGTH = 4;

const SINGLE_QUOTES = /[‘’‚‛′]/g;
const DOUBLE_QUOTES = /[“”„‟″]/g;

export function normalizeForQuote(text: string): string {
  return text
    .normalize("NFC")
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(/\s+/gu, " ")
    .trim();
}

export function quoteAppearsIn(quote: string, source: string): boolean {
  const q = normalizeForQuote(quote);
  if (q.length < MIN_QUOTE_LENGTH) return false;
  return normalizeForQuote(source).includes(q);
}
