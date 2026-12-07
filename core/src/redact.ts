import { createHash } from "node:crypto";

export const REDACTED = "[REDACTED]";

/** One change made to a stored document, so the raw viewer can mark it. */
export interface Redaction {
  /** Dotted path into the raw document, e.g. `response.body.detail` or `request.headers.authorization`. */
  path: string;
  reason: string;
}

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

function childPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  return parent ? `${parent}.${key}` : key;
}

export function redactHeaders(headers: Record<string, string>, log?: Redaction[], at = "headers"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (SECRET_HEADERS.has(name.toLowerCase())) {
      out[name] = REDACTED;
      log?.push({ path: childPath(at, name), reason: "credential header" });
    } else out[name] = value;
  }
  return out;
}

export function redactUrl(url: string, log?: Redaction[], at = "url"): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  let changed = false;
  if (parsed.username || parsed.password) {
    parsed.username = "";
    parsed.password = "";
    log?.push({ path: at, reason: "credentials in the URL" });
    changed = true;
  }
  for (const name of [...parsed.searchParams.keys()]) {
    if (SECRET_FIELD.test(name)) {
      parsed.searchParams.set(name, REDACTED);
      log?.push({ path: `${at}?${name}`, reason: "credential query parameter" });
      changed = true;
    }
  }
  return changed ? parsed.toString() : url;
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

/**
 * For request bodies we built ourselves: fields with credential names become `[REDACTED]`, and
 * inline images become their size and digest. Response bodies never go through this; they only
 * lose literal secrets (`scrubSecretsDeep`), so they stay as received.
 */
export function redactBody(value: unknown, log?: Redaction[], at = "body"): unknown {
  if (Array.isArray(value)) return value.map((v, i) => redactBody(v, log, childPath(at, i)));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_FIELD.test(k)) {
        out[k] = REDACTED;
        log?.push({ path: childPath(at, k), reason: "credential field" });
      } else out[k] = redactBody(v, log, childPath(at, k));
    }
    return out;
  }
  if (typeof value === "string") {
    const summary = summarizeDataUri(value);
    if (summary !== value) log?.push({ path: at, reason: "inline image replaced by its size and SHA-256" });
    return summary;
  }
  return value;
}

interface SecretForm {
  pattern: RegExp;
  reason: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The literal key plus the encodings a server is likely to echo it in. Secrets shorter than 6 characters are ignored. */
function secretForms(secrets: readonly string[]): SecretForm[] {
  const forms = new Map<string, SecretForm>();
  const add = (text: string, reason: string, caseless = false) => {
    if (!text || forms.has(text)) return;
    forms.set(text, { pattern: new RegExp(escapeRegExp(text), caseless ? "gi" : "g"), reason });
  };
  for (const secret of secrets) {
    if (secret.length < 6) continue;
    add(secret, "contained the API key");
    // Percent-encoding hex digits may come back in either case.
    add(encodeURIComponent(secret), "contained the API key (URL-encoded)", true);
    add(new URLSearchParams({ k: secret }).toString().slice(2), "contained the API key (form-encoded)", true);
    const b64 = Buffer.from(secret, "utf8").toString("base64");
    add(b64, "contained the API key (base64)");
    add(b64.replace(/=+$/, ""), "contained the API key (base64)");
    add(Buffer.from(secret, "utf8").toString("base64url"), "contained the API key (base64url)");
  }
  // Longest first, so a shorter form never splits a longer one.
  return [...forms.entries()].sort(([a], [b]) => b.length - a.length).map(([, f]) => f);
}

function scrubWith(text: string, forms: readonly SecretForm[]): { text: string; reasons: string[] } {
  let out = text;
  const reasons: string[] = [];
  for (const form of forms) {
    const next = out.replace(form.pattern, REDACTED);
    if (next !== out) {
      reasons.push(form.reason);
      out = next;
    }
  }
  return { text: out, reasons };
}

/** Removes every known secret, in its literal and encoded forms, from a piece of text (error messages, logs). */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  return scrubWith(text, secretForms(secrets)).text;
}

/**
 * Returns a copy of `value` with every known secret removed from its strings and object keys,
 * logging one redaction per changed location. Nothing else is touched.
 */
export function scrubSecretsDeep<T>(value: T, secrets: readonly string[], log?: Redaction[], at = ""): T {
  const forms = secretForms(secrets);
  if (forms.length === 0) return value;
  const walk = (v: unknown, path: string): unknown => {
    if (typeof v === "string") {
      const { text, reasons } = scrubWith(v, forms);
      for (const reason of reasons) log?.push({ path, reason });
      return text;
    }
    if (Array.isArray(v)) return v.map((item, i) => walk(item, childPath(path, i)));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
        const { text: key, reasons } = scrubWith(k, forms);
        for (const reason of reasons) log?.push({ path: childPath(path, key), reason: `key ${reason}` });
        out[key] = walk(child, childPath(path, key));
      }
      return out;
    }
    return v;
  };
  return walk(value, at) as T;
}
