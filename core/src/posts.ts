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
}

export interface WebResult {
  title: string;
  link: string;
  snippet: string;
  call_id: string;
  raw_response_url: string;
}

/** An image handed to Chutes and to the matcher: bytes when we have them, otherwise a URL. */
export interface ImageRef {
  url?: string;
  bytes?: Uint8Array;
  mime?: string;
  sha256?: string;
}
