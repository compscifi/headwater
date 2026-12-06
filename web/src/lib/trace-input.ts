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

export type TraceInput =
  | { kind: LinkKind; url: string }
  | { kind: "image_upload"; name: string; type: AcceptedImageType; size: number };

export type ParseResult =
  | { ok: true; input: TraceInput }
  | { ok: false; error: string };

const X_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com"]);
const REDDIT_HOSTS = new Set(["reddit.com", "old.reddit.com", "new.reddit.com", "np.reddit.com"]);
const IMAGE_PATH = /\.(jpe?g|png|webp|gif)$/i;

function stripWww(host: string): string {
  return host.startsWith("www.") ? host.slice(4) : host;
}

function classifyUrl(url: URL): LinkKind | null {
  const host = stripWww(url.hostname.toLowerCase());
  if (X_HOSTS.has(host)) {
    return /^\/[A-Za-z0-9_]{1,15}\/status\/\d+/.test(url.pathname) ? "x_post" : null;
  }
  if (REDDIT_HOSTS.has(host)) {
    return /^\/r\/[^/]+\/comments\/[a-z0-9]+/i.test(url.pathname) ? "reddit_post" : null;
  }
  if (host === "redd.it") {
    return /^\/[a-z0-9]+\/?$/i.test(url.pathname) ? "reddit_post" : null;
  }
  return IMAGE_PATH.test(url.pathname) ? "image_url" : null;
}

const UNRECOGNISED =
  "Paste a link to an X post, a Reddit post, or an image file (.jpg, .png, .webp, .gif).";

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
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      ctx.addIssue({ code: "custom", message: "Only web links (https) can be traced." });
      return z.NEVER;
    }
    if (url.username || url.password) {
      ctx.addIssue({ code: "custom", message: "Links with a username or password are not accepted." });
      return z.NEVER;
    }
    const kind = classifyUrl(url);
    if (!kind) {
      ctx.addIssue({ code: "custom", message: UNRECOGNISED });
      return z.NEVER;
    }
    url.hash = "";
    return { kind, url: url.toString() } satisfies TraceInput;
  });

const uploadSchema = z.object({
  name: z.string().trim().min(1).max(255),
  type: z.enum(ACCEPTED_IMAGE_TYPES, {
    error: "Upload a JPEG, PNG, WebP or GIF image.",
  }),
  size: z
    .number()
    .int()
    .positive("The file is empty.")
    .max(MAX_UPLOAD_BYTES, "Images up to 4 MB can be uploaded."),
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

export function parseUpload(file: { name: string; type: string; size: number }): ParseResult {
  const result = uploadSchema.safeParse(file);
  return result.success
    ? { ok: true, input: { kind: "image_upload", ...result.data } }
    : { ok: false, error: firstMessage(result.error) };
}

/** Body of a JSON `POST /api/trace`. Uploads arrive as multipart form data instead. */
export const traceJsonBody = z.object({ link: z.string() });
