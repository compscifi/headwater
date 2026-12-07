import type { MatchEvidence, Receipt, RowState } from "@headwater/core";

/** One line of the receipt, in plain terms. Everything here comes from the receipt; nothing is added. */
export type ListRow = {
  key: string;
  title: string;
  /** "X", "Reddit", "Web" or null. */
  platform: string | null;
  /** "SN22 Desearch", "SN64 Chutes", or null for local work. */
  source: string | null;
  state: RowState;
  /** What the post said, or what was read from the image. */
  said: string | null;
  who: string | null;
  when: string | null;
  /** Local image-match result for a copy, in words. Null when no comparison applies. */
  match: { text: string; confirmed: boolean } | null;
  /** Why a row is empty or was not checked. */
  reason: string | null;
  /** Extra lines (drift quotes, amplifier accounts). */
  details: string[];
  callId: string | null;
  isHeadwater: boolean;
};

const PLATFORM: Record<string, string> = { x: "X", reddit: "Reddit", web: "Web", upload: "Your image", text: "Pasted text" };
const SUBNET: Record<string, string> = {
  desearch: "SN22 Desearch",
  data_universe: "SN13 Data Universe",
  chutes: "SN64 Chutes",
  its_ai: "SN32 It's AI",
};

const platformName = (p: string | null) => (p ? (PLATFORM[p] ?? p) : null);
const subnetName = (s: string) => SUBNET[s] ?? null;

/** "20 Nov 2026, 14:05 UTC", the same on the server and in every browser. */
export function formatWhen(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(date);
  return `${day}, ${time} UTC`;
}

/** "9 months", "3 days", "5 hours": how long before the traced post the earliest copy appeared. */
export function formatGap(ms: number | null): string | null {
  if (ms === null || ms <= 0) return null;
  const hours = ms / 3_600_000;
  const days = hours / 24;
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (hours < 1) return `${plural(Math.max(1, Math.round(ms / 60_000)), "minute")}`;
  if (hours < 48) return plural(Math.round(hours), "hour");
  if (days < 60) return plural(Math.round(days), "day");
  if (days < 730) return plural(Math.round(days / 30.4), "month");
  return plural(Math.round(days / 365.25), "year");
}

/** The matcher's verdict in words: what ran, and the numbers it returned. */
export function matchLine(match: MatchEvidence): { text: string; confirmed: boolean } {
  const bits = match.phash_distance !== null && match.dhash_distance !== null ? `pHash ${match.phash_distance}/64, dHash ${match.dhash_distance}/64` : null;
  switch (match.method) {
    case "perceptual_hash":
      return { confirmed: true, text: `Same image, confirmed by a pixel check after a perceptual-hash match (${bits}).` };
    case "orb_ransac":
      return {
        confirmed: true,
        text: `Same image, confirmed by keypoint matching: ${match.inliers} RANSAC inliers (ratio ${match.inlier_ratio?.toFixed(2)}), pixels agree after alignment.`,
      };
    case "none":
      return { confirmed: false, text: `Not the same image. ${bits}; ${match.inliers} RANSAC inliers.` };
    case "text_exact":
      return { confirmed: match.verified, text: match.reason };
    default:
      return { confirmed: false, text: match.reason };
  }
}

const DRIFT_LABEL: Record<string, string> = {
  same_claim: "The caption says the same thing.",
  context_added: "The later caption adds context.",
  context_removed: "The later caption leaves out context the first poster gave.",
  contradicts: "The later caption contradicts the first poster.",
};

/** Rows in reading order: the post, the image read, each earlier copy, the caption drift, then the spread. */
export function buildList(receipt: Receipt): ListRow[] {
  const rows: ListRow[] = [];
  const v = receipt.viral_post;
  rows.push({
    key: "viral_post",
    title: "The post you traced",
    platform: platformName(v.platform),
    source: subnetName(v.subnet),
    state: v.state,
    said: v.caption,
    who: v.author,
    when: formatWhen(v.posted_at),
    match: null,
    reason: v.reason,
    details: [],
    callId: v.call_id,
    isHeadwater: false,
  });

  const d = receipt.describe;
  rows.push({
    key: "describe",
    title: "What the image shows",
    platform: null,
    source: subnetName(d.subnet),
    state: d.state,
    said: d.scene,
    who: null,
    when: null,
    match: null,
    reason: d.reason,
    details: [
      ...(d.ocr_text ? [`Text in the image: ${d.ocr_text}`] : []),
      ...(d.queries.length > 0 ? [`Searched for: ${d.queries.map((q) => q.join(" ")).join("; ")}`] : []),
    ],
    callId: d.call_id,
    isHeadwater: false,
  });

  for (const c of receipt.copies) {
    rows.push({
      key: c.copy_id,
      title: receipt.headwater.copy_id === c.copy_id ? "Earlier copy, the earliest confirmed" : "Earlier copy",
      platform: platformName(c.platform),
      source: subnetName(c.subnet),
      state: c.state,
      said: c.caption,
      who: c.author,
      when: formatWhen(c.posted_at),
      match: c.state === "result" ? matchLine(c.match) : null,
      reason: c.reason,
      details: [],
      callId: c.call_id,
      isHeadwater: receipt.headwater.copy_id === c.copy_id,
    });
  }

  const drift = receipt.drift;
  rows.push({
    key: "drift",
    title: "How the caption changed",
    platform: null,
    source: subnetName(drift.subnet),
    state: drift.state,
    said: drift.label ? (DRIFT_LABEL[drift.label] ?? null) : null,
    who: null,
    when: null,
    match: null,
    reason: drift.reason,
    details: drift.quotes.map((q) =>
      q.verified
        ? `Quoted from the ${q.side === "headwater" ? "earliest copy" : "traced post"}: "${q.text}"`
        : `A quote the model offered was not found word for word, so it is dropped: "${q.text}"`,
    ),
    callId: drift.call_id,
    isHeadwater: false,
  });

  const a = receipt.amplifiers;
  rows.push({
    key: "amplifiers",
    title: "Who carried it further",
    platform: null,
    source: subnetName(a.subnet),
    state: a.state,
    said:
      a.state === "result"
        ? `${a.accounts.length} account${a.accounts.length === 1 ? "" : "s"} posted matching text after it. Matched by text, so their images were not compared.`
        : null,
    who: null,
    when: null,
    match: null,
    reason: a.reason,
    details: a.accounts.map(
      (acc) => `${acc.username}${acc.followers !== null ? `, ${acc.followers.toLocaleString("en-GB")} followers` : ""}: ${acc.matching_posts} matching post${acc.matching_posts === 1 ? "" : "s"}`,
    ),
    callId: a.call_id,
    isHeadwater: false,
  });
  return rows;
}

export type Headline =
  | { found: true; who: string | null; when: string | null; said: string | null; gap: string | null; url: string | null; platform: string | null; source: string | null; match: string | null; callId: string | null }
  | { found: false; text: string; reason: string | null };

/** The one-line answer at the top: the earliest confirmed copy, or an honest "none found". */
export function headline(receipt: Receipt): Headline {
  const h = receipt.headwater;
  if (h.state !== "result") {
    return {
      found: false,
      text: h.state === "none_found" ? "No earlier copy found in the searched window." : "No earlier copy could be confirmed.",
      reason: h.reason,
    };
  }
  const copy = receipt.copies.find((c) => c.copy_id === h.copy_id);
  return {
    found: true,
    who: h.author,
    when: formatWhen(h.posted_at),
    said: h.caption,
    gap: formatGap(h.gap_ms),
    url: h.url,
    platform: platformName(h.platform),
    source: subnetName(h.subnet),
    match: copy ? matchLine(copy.match).text : null,
    callId: h.call_id,
  };
}
