import { z } from "zod";

/** Vercel functions reject request bodies over 4.5 MB, so uploads stop below that. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

export const ACCEPTED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export type AcceptedImageType = (typeof ACCEPTED_IMAGE_TYPES)[number];

export type LinkKind = "x_post" | "reddit_post" | "image_url";

/** What a browser reports for a file it cannot name (some platforms for .webp). The server decides from the bytes. */
export const GENERIC_MIME_TYPES = ["", "application/octet-stream"] as const;

export type TraceInput =
  | { kind: LinkKind; url: string }
  | { kind: "image_upload"; name: string; type: AcceptedImageType | (typeof GENERIC_MIME_TYPES)[number]; size: number };

export type ParseResult =
  | { ok: true; input: TraceInput }
  | { ok: false; error: string };

/** x.com, its old names, and the embed-fixer mirrors people paste from group chats. */
const X_HOSTS = new Set([
  "x.com",
  "mobile.x.com",
  "twitter.com",
  "mobile.twitter.com",
  "vxtwitter.com",
  "fxtwitter.com",
  "fixupx.com",
  "fixvx.com",
]);
const REDDIT_HOSTS = new Set([
  "reddit.com",
  "old.reddit.com",
  "new.reddit.com",
  "np.reddit.com",
  "m.reddit.com",
  "sh.reddit.com",
]);

const X_STATUS = /^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,20})(?:\/|$)/;
const X_WEB_STATUS = /^\/i\/web\/status\/(\d{1,20})(?:\/|$)/;
const REDDIT_COMMENTS = /^\/r\/([A-Za-z0-9_]{1,21})\/comments\/([a-z0-9]{1,12})(?:\/|$)/i;
const REDDIT_BARE_COMMENTS = /^\/(?:comments|gallery)\/([a-z0-9]{1,12})\/?$/i;
const REDDIT_SHARE = /^\/r\/([A-Za-z0-9_]{1,21})\/s\/([A-Za-z0-9]{1,20})\/?$/;
const REDD_IT = /^\/([a-z0-9]{1,12})\/?$/i;
const IMAGE_PATH = /\.(jpe?g|png|webp|gif)$/i;
const PBS_MEDIA = /^\/media\/[A-Za-z0-9_-]+$/;
const PBS_FORMATS = new Set(["jpg", "jpeg", "png", "webp"]);

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan"];

/**
 * True for hosts that can only mean this machine or a private network:
 * IP literals (IPv4, and IPv6 in brackets), localhost, single-label names
 * and the local-only suffixes.
 *
 * The WHATWG URL parser has already folded decimal, hex and octal IPv4 forms
 * (`2130706433`, `0x7f.1`) into dotted quads, so one pattern covers them.
 * No real post or image link uses an IP literal, so all of them are refused,
 * not only the private ranges.
 *
 * This check sees only the text of the link. A public-looking name can still
 * resolve to 127.0.0.1, 10.x or 169.254.169.254, or redirect there. The
 * fetcher in `core/` must resolve DNS itself and refuse loopback, private,
 * link-local, CGNAT and unique-local addresses on the first request and on
 * every redirect, with a byte cap and a timeout.
 */
function isLocalHost(host: string): boolean {
  if (host.startsWith("[") || IPV4_LITERAL.test(host)) return true;
  if (host === "localhost" || !host.includes(".")) return true;
  return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function normaliseHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

/** Classifies a link and rewrites post links to one canonical form, dropping share-tracking queries. */
function classifyUrl(url: URL, host: string): TraceInput | null {
  if (X_HOSTS.has(host)) {
    const web = X_WEB_STATUS.exec(url.pathname);
    if (web) return { kind: "x_post", url: `https://x.com/i/status/${web[1]}` };
    const status = X_STATUS.exec(url.pathname);
    if (status) return { kind: "x_post", url: `https://x.com/${status[1]}/status/${status[2]}` };
    return null;
  }

  if (REDDIT_HOSTS.has(host)) {
    const comments = REDDIT_COMMENTS.exec(url.pathname);
    if (comments) {
      return {
        kind: "reddit_post",
        url: `https://www.reddit.com/r/${comments[1]}/comments/${comments[2].toLowerCase()}/`,
      };
    }
    const bare = REDDIT_BARE_COMMENTS.exec(url.pathname);
    if (bare) {
      return { kind: "reddit_post", url: `https://www.reddit.com/comments/${bare[1].toLowerCase()}/` };
    }
    // App share links hide the post id behind a redirect; the pipeline resolves it.
    const share = REDDIT_SHARE.exec(url.pathname);
    if (share) {
      return { kind: "reddit_post", url: `https://www.reddit.com/r/${share[1]}/s/${share[2]}` };
    }
    return null;
  }

  if (host === "redd.it") {
    const short = REDD_IT.exec(url.pathname);
    return short
      ? { kind: "reddit_post", url: `https://www.reddit.com/comments/${short[1].toLowerCase()}/` }
      : null;
  }

  // X serves media as /media/<id>?format=jpg&name=large, with the type in the query.
  if (host === "pbs.twimg.com" && PBS_MEDIA.test(url.pathname)) {
    const format = url.searchParams.get("format")?.toLowerCase();
    return format && PBS_FORMATS.has(format) ? { kind: "image_url", url: url.toString() } : null;
  }

  return IMAGE_PATH.test(url.pathname) ? { kind: "image_url", url: url.toString() } : null;
}

const UNRECOGNISED =
  "Paste a link to an X post, a Reddit post, or an image file (.jpg, .png, .webp, .gif).";
export const NOT_AN_IMAGE = "That file is not a JPEG, PNG, WebP or GIF image.";

const linkSchema = z
  .string()
  .trim()
  .min(1, "Paste a post link or an image link.")
  .max(2048, "That link is too long.")
  .transform((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: UNRECOGNISED });
      return z.NEVER;
    }
    if (url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "Only https links can be traced." });
      return z.NEVER;
    }
    if (url.username || url.password) {
      ctx.addIssue({ code: "custom", message: "Links with a username or password are not accepted." });
      return z.NEVER;
    }
    if (url.port) {
      ctx.addIssue({ code: "custom", message: "Links with a port number are not accepted." });
      return z.NEVER;
    }
    const host = normaliseHost(url.hostname);
    if (isLocalHost(host)) {
      ctx.addIssue({
        code: "custom",
        message: "Links to an IP address or a local network name are not accepted.",
      });
      return z.NEVER;
    }
    url.hash = "";
    const input = classifyUrl(url, host);
    if (!input) {
      ctx.addIssue({ code: "custom", message: UNRECOGNISED });
      return z.NEVER;
    }
    return input;
  });

// Size before type, so an empty file reports "empty" rather than "not an image".
const uploadFields = {
  name: z.string().trim().min(1).max(255),
  size: z
    .number()
    .int()
    .positive("The file is empty.")
    .max(MAX_UPLOAD_BYTES, "Images up to 4 MB can be uploaded."),
};
const uploadSchema = z.object({ ...uploadFields, type: z.enum(ACCEPTED_IMAGE_TYPES, { error: NOT_AN_IMAGE }) });
const browserUploadSchema = z.object({
  ...uploadFields,
  type: z.enum([...ACCEPTED_IMAGE_TYPES, ...GENERIC_MIME_TYPES], { error: NOT_AN_IMAGE }),
});

function firstMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? UNRECOGNISED;
}

export function parseLink(value: unknown): ParseResult {
  const result = linkSchema.safeParse(value);
  return result.success
    ? { ok: true, input: result.data }
    : { ok: false, error: firstMessage(result.error) };
}

/**
 * The browser calls this with the file's declared type for quick feedback, and a generic type
 * ("" or application/octet-stream) goes through to the server, which reads the bytes. The server
 * passes the type read from the file's bytes (`sniffImageType`) instead, and gets no such leeway.
 */
export function parseUpload(
  file: { name: string; type: string; size: number },
  options: { allowGenericType?: boolean } = {},
): ParseResult {
  const result = (options.allowGenericType ? browserUploadSchema : uploadSchema).safeParse(file);
  return result.success
    ? { ok: true, input: { kind: "image_upload", ...result.data } }
    : { ok: false, error: firstMessage(result.error) };
}

export const SNIFF_BYTES = 12;

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

/** Reads the image type from the file's leading bytes; null for anything else. */
export function sniffImageType(bytes: Uint8Array): AcceptedImageType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  return null;
}

/**
 * Body of a JSON `POST /api/trace`: a pasted link, or the id of an example. Uploads arrive as multipart
 * form data instead.
 */
export const traceJsonBody = z.union([
  z.object({ chip: z.string().min(1).max(80) }),
  z.object({ link: z.string() }),
]);
