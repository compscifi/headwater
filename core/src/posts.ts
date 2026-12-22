import type { Platform, SubnetName } from "./schema.ts";

/** One post from any search adapter, normalized so the orchestrator can pool candidates. */
export interface SocialPost {
  platform: Platform;
  id: string;
  url: string;
  author: string | null;
  author_followers: number | null;
  /** ISO 8601 UTC, or null when the source gave no parseable time. */
  posted_at: string | null;
  text: string;
  media: { url: string; type: string }[];
  subnet: SubnetName;
  call_id: string;
  raw_response_url: string;
  /** Best position in any search answer that returned it, 0 first. Set by the search step. */
  rank?: number;
}

export interface WebResult {
  title: string;
  link: string;
  snippet: string;
  /** YYYY-MM-DD from Desearch's web index; null for a plain web search, which has no dates. */
  published_date: string | null;
  call_id: string;
  raw_response_url: string;
}

/** An image handed to Chutes and to the matcher. Chutes may take a URL; the matcher takes bytes only. */
export interface ImageRef {
  url?: string;
  bytes?: Uint8Array;
  mime?: string;
  sha256?: string;
  /**
   * Set when core refused to download this URL (private address, bad scheme). Such an image is never
   * forwarded to a vendor: Chutes would fetch it from its side, and the URL names an internal host.
   */
  withheld?: boolean;
  /** Set by the fixture image loader on an image we made ourselves: what it is, in one sentence. */
  note?: string;
}

/** An image that could not be loaded or was not passed as bytes; its candidate is recorded as not compared. */
export class ImageInputError extends Error {
  override name = "ImageInputError";
}
