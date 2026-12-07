import { createHash } from "node:crypto";

export const REDACTED = "[REDACTED]";

const SECRET_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "cookie",
  "set-cookie",
  "x-bittensor-signature",
]);

// Exact names only: a loose /key/ would also hit Data Universe's `keywords`.
const SECRET_FIELD =
  /^(api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|secret|client[_-]?secret|password|authorization|auth|signature|sig)$/i;

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = SECRET_HEADERS.has(name.toLowerCase()) ? REDACTED : value;
  }
  return out;
}

export function redactUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.username || parsed.password) {
    parsed.username = "";
    parsed.password = "";
  }
  for (const name of [...parsed.searchParams.keys()]) {
    if (SECRET_FIELD.test(name)) parsed.searchParams.set(name, REDACTED);
  }
  return parsed.toString();
}

const DATA_URI = /^data:([^;,]+);base64,(.*)$/s;

/** Inline images are replaced by their size and digest so raw files stay small and still identify the bytes. */
function summarizeDataUri(value: string): string {
  const m = DATA_URI.exec(value);
  if (!m) return value;
  const bytes = Buffer.from(m[2] ?? "", "base64");
  const digest = createHash("sha256").update(bytes).digest("hex");
  return `data:${m[1]};base64,[${bytes.length} bytes omitted, sha256 ${digest}]`;
}

export function redactBody(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactBody);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_FIELD.test(k) ? REDACTED : redactBody(v);
    }
    return out;
  }
  if (typeof value === "string") return summarizeDataUri(value);
  return value;
}

/** Last line of defence: removes any literal occurrence of a known secret from serialized text. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 6) out = out.split(secret).join(REDACTED);
  }
  return out;
}
