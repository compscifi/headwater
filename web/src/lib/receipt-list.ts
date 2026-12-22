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
  match: { text: string; short: string; confirmed: boolean } | null;
  /** Why a row is empty or was not checked. */
  reason: string | null;
  /** Extra lines (drift quotes, amplifier accounts). */
  details: string[];
  /** Every subnet call behind this row, the main one first. Empty when the row made no call. */
  callIds: string[];
  isHeadwater: boolean;
  /** One sentence naming an image we made ourselves for an offline receipt, so a reader can tell it from a real re-upload. */
  imageNote?: string | null;
  /** A candidate the matcher rejected or never compared. Shown after the confirmed copies, and quieter. */
  rejected: boolean;
  /** The image the post carried, as the receipt names it (a copy's or the traced post's `media_url`). */
  mediaUrl?: string | null;
};

const PLATFORM: Record<string, string> = { x: "X", reddit: "Reddit", web: "Web", upload: "Your image", text: "Pasted text" };
const SUBNET: Record<string, string> = {
  desearch: "SN22 Desearch",
  data_universe: "SN13 Data Universe",
  chutes: "SN64 Chutes",
  its_ai: "SN32 It's AI",
};

export const platformName = (p: string | null) => (p ? (PLATFORM[p] ?? p) : null);
export const subnetName = (s: string) => SUBNET[s] ?? null;

/** "20 Nov 2026, 14:05 UTC", the same on the server and in every browser. */
export function formatWhen(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(date);
  return `${day}, ${time} UTC`;
}

/** "7 Dec 2025", the same on the server and in every browser. */
export function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}

/** A reason ends in a full stop on the page, whatever the pipeline wrote. */
const sentence = (text: string | null): string | null => (text && !/[.!?]$/.test(text.trim()) ? `${text.trim()}.` : text);

const callIdsOf = (row: { call_id: string | null; related_call_ids: string[] }): string[] =>
  [...new Set([...(row.call_id ? [row.call_id] : []), ...row.related_call_ids])];

/** "9 months", "3 days", "5 hours": how long before the traced post the earliest copy appeared. */
export function formatGap(ms: number | null): string | null {
  if (ms === null || ms <= 0) return null;
  const hours = ms / 3_600_000;
  const days = hours / 24;
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (hours < 1) return `${plural(Math.max(1, Math.round(ms / 60_000)), "minute")}`;
  if (hours < 48) return plural(Math.round(hours), "hour");
  if (days < 61) return plural(Math.round(days), "day");
  // Months and years round down: a receipt never says an image is older than it is.
  if (days < 730) return plural(Math.floor(days / 30.44), "month");
  return plural(Math.floor(days / 365.25), "year");
}

/** The matcher's verdict in words: what ran, and the numbers it returned. */
export function matchLine(match: MatchEvidence): { text: string; short: string; confirmed: boolean } {
  const bits = match.phash_distance !== null && match.dhash_distance !== null ? `pHash ${match.phash_distance}/64, dHash ${match.dhash_distance}/64` : null;
  switch (match.method) {
    case "perceptual_hash":
      return { confirmed: true, short: `Same image: ${match.phash_distance !== null ? `pHash ${match.phash_distance}/64` : "pixel check"}`, text: `Same image, confirmed by a pixel check after a perceptual-hash match (${bits}).` };
    case "orb_ransac":
      return {
        confirmed: true,
        short: `Same image: ${match.inliers} RANSAC inliers`,
        text: `Same image, confirmed by keypoint matching: ${match.inliers} RANSAC inliers (ratio ${match.inlier_ratio?.toFixed(2)}), pixels agree after alignment.`,
      };
    case "none":
      return { confirmed: false, short: `Not the same image: ${match.inliers} RANSAC inliers`, text: `Not the same image. ${bits}; ${match.inliers} RANSAC inliers.` };
    case "text_exact":
      return { confirmed: match.verified, short: match.reason, text: match.reason };
    default:
      return { confirmed: false, short: match.reason, text: match.reason };
  }
}

/**
 * The phone form of a raw-call label: the method and the last path segment, "POST …/OnDemandData", for a long path.
 * Anything after " · " (the query or account that tells two calls apart) stays.
 */
export function shortEndpoint(label: string): string {
  const [endpoint, ...rest] = label.split(" · ");
  const m = /^(\S+) (\/\S+)$/.exec(endpoint);
  if (!m || m[2].length <= 24) return label;
  const last = m[2].slice(m[2].lastIndexOf("/") + 1);
  return [`${m[1]} …/${last}`, ...rest].join(" · ");
}

/** What a phone shows in place of a stop's image prose: the figure that matters, and a hint that an image note is inside. */
export function foldSummary(row: Pick<ListRow, "match" | "imageNote">): string | null {
  if (!row.imageNote) return row.match?.short ?? null;
  return row.match ? `${row.match.short} · image note` : "Image note";
}

const DRIFT_LABEL: Record<string, string> = {
  same_claim: "The caption says the same thing.",
  context_added: "The later caption adds context.",
  context_removed: "The later caption leaves out context the first poster gave.",
  contradicts: "The later caption contradicts the first poster.",
};

/** A candidate is only an "earlier copy" if the matcher confirmed it. */
function copyTitle(c: Receipt["copies"][number], isHeadwater: boolean): string {
  if (c.state === "result" && c.match.verified) return isHeadwater ? "Earliest confirmed copy" : "Earlier copy";
  if (c.state === "result" && c.match.method === "none") return "Earlier post, not the same image";
  return "Earlier post, not compared";
}

/** Alt text for a post's picture: "Image in the earliest confirmed copy", "Image in the post you traced", "Image in example_archive’s post". */
export function imageAlt(who: string | null, label?: string): string {
  if (label) return `Image in ${/^the /i.test(label) ? label.replace(/^The /, "the ") : `the ${label.toLowerCase()}`}`;
  if (who) return `Image in ${who}’s post`;
  return "Image in this post";
}

/** The traced post as a row. Also built live, from the stream, before the receipt exists. */
export function viralRow(v: Receipt["viral_post"]): ListRow {
  return {
    key: "viral_post",
    title: "The post you traced",
    platform: platformName(v.platform),
    source: subnetName(v.subnet),
    state: v.state,
    said: v.caption,
    who: v.author,
    when: formatWhen(v.posted_at),
    match: null,
    reason: sentence(v.reason),
    details: [],
    callIds: callIdsOf(v),
    isHeadwater: false,
    rejected: false,
    mediaUrl: v.media_url,
  };
}

/** One compared candidate as a row. Also built live, from a copy's `row_result`, before the receipt exists. */
export function copyRow(c: Receipt["copies"][number], isHeadwater: boolean): ListRow {
  const confirmed = c.state === "result" && c.match.verified;
  return {
    key: c.copy_id,
    title: copyTitle(c, isHeadwater),
    platform: platformName(c.platform),
    source: subnetName(c.subnet),
    state: c.state,
    said: c.caption,
    who: c.author,
    when: formatWhen(c.posted_at),
    match: c.state === "result" ? matchLine(c.match) : null,
    reason: sentence(c.reason),
    details: [],
    callIds: callIdsOf(c),
    isHeadwater,
    imageNote: c.image_note,
    rejected: !confirmed,
    mediaUrl: c.media_url,
  };
}

/** Rows in reading order: the post, the image read, each earlier copy, the caption drift, then the spread. */
export function buildList(receipt: Receipt): ListRow[] {
  const rows: ListRow[] = [];
  const v = receipt.viral_post;
  rows.push(viralRow(v));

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
    reason: d.state === "result" && !d.scene ? "The image was not read. The search queries were written from the caption alone." : sentence(d.reason),
    details: [
      ...(d.ocr_text ? [`Text in the image: ${d.ocr_text}`] : []),
      ...(d.queries.length > 0 ? [`Queries written: ${d.queries.map((q) => q.join(" ")).join("; ")}`] : []),
      ...unsentLines(receipt),
    ],
    callIds: callIdsOf(d),
    isHeadwater: false,
    rejected: false,
  });

  const copyRows = receipt.copies.map((c) => copyRow(c, receipt.headwater.copy_id === c.copy_id));
  rows.push(...copyRows.filter((r) => !r.rejected), ...copyRows.filter((r) => r.rejected));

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
    reason: sentence(drift.reason),
    details: drift.quotes
      .filter((q) => q.verified)
      .map((q) => `Quoted from the ${q.side === "headwater" ? "earliest copy" : "traced post"}: "${q.text}"`),
    callIds: callIdsOf(drift),
    isHeadwater: false,
    rejected: false,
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
    reason:
      a.state !== "result" && !v.posted_at
        ? "No post time was given, so there is no window after it to measure spread in."
        : sentence(a.reason),
    details: a.accounts.map(
      (acc) => `${acc.username}${acc.followers !== null ? `, ${acc.followers.toLocaleString("en-GB")} followers` : ""}: ${acc.matching_posts} matching post${acc.matching_posts === 1 ? "" : "s"}`,
    ),
    callIds: callIdsOf(a),
    isHeadwater: false,
    rejected: false,
  });
  return rows.map((row) => (row.callIds.length === 0 ? { ...row, source: null } : row));
}

export type Headline =
  | { found: true; who: string | null; when: string | null; gap: string | null; platform: string | null; copyId: string | null }
  | { found: false; text: string; reason: string | null };

/** The one-line answer at the top: who and when for the earliest confirmed copy, or an honest "none found". */
export function headline(receipt: Receipt): Headline {
  const h = receipt.headwater;
  if (h.state !== "result") {
    const starts = receipt.searched.windows.map((w) => Date.parse(w.start)).filter((t) => !Number.isNaN(t));
    const ends = receipt.searched.windows.map((w) => Date.parse(w.end)).filter((t) => !Number.isNaN(t));
    const from = starts.length > 0 ? formatDay(new Date(Math.min(...starts)).toISOString()) : null;
    const to = ends.length > 0 ? formatDay(new Date(Math.max(...ends)).toISOString()) : null;
    const text =
      h.state === "none_found"
        ? from && to
          ? `No earlier copy found between ${from} and ${to}.`
          : "No earlier copy found in the searched window."
        : "No earlier copy could be confirmed.";
    // The pipeline's own reason repeats the sentence above for a plain negative; keep it only when it adds something.
    const reason = h.reason && !h.reason.startsWith("No earlier copy found in the searched window") ? sentence(h.reason) : null;
    return { found: false, text, reason };
  }
  return { found: true, who: h.author, when: formatWhen(h.posted_at), gap: formatGap(h.gap_ms), platform: platformName(h.platform), copyId: h.copy_id };
}

/**
 * The words around "None". They only say no earlier copy was found when every earlier post that came back was compared;
 * otherwise they say what was not checked.
 */
export function negativeWords(receipt: Receipt): { lede: string; results: string; timing: string; caveat: string } {
  const { compared, not_compared: skipped } = receipt.searched.candidates;
  const unproven = receipt.headwater.state !== "none_found";
  const posts = (n: number) => `${n} earlier post${n === 1 ? "" : "s"}`;
  let timing = "No copy came back to check against your picture";
  if (compared > 0) timing = `${compared} ${compared === 1 ? "copy" : "copies"} checked, none the same image${skipped > 0 ? `; ${skipped} not compared` : ""}`;
  else if (skipped > 0) timing = `${posts(skipped)} came back, none compared`;
  return {
    lede: unproven ? "No earlier copy could be confirmed in the searched window" : "No earlier copy found in the searched window",
    results: skipped > 0 ? "none confirmed as the same image" : "none the same image",
    timing,
    caveat:
      skipped > 0
        ? `This does not prove the image is new. ${posts(skipped)} turned up and ${skipped === 1 ? "was" : "were"} not compared, so an earlier copy may be among them.`
        : "This does not prove the image is new. It means nothing earlier turned up in what these subnets index, over these dates.",
  };
}

/** One search request, in words: where, over which dates, for what, and what came back. */
export type SearchLine = {
  callId: string;
  platform: string;
  source: string;
  endpoint: string;
  dates: string;
  query: string;
  outcome: string;
  start: string | null;
  end: string | null;
};

/** Searches that differ only by date window: one platform, one subnet, one query. */
export type SearchGroup = {
  platform: string;
  source: string;
  query: string;
  /** True for a post search over dates that are not one of the receipt's windows: the amplifier step's look at who carried the post. */
  after: boolean;
  windows: { callId: string; label: string; outcome: string; endpoint: string }[];
};

const asRecord = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** How many items a stored subnet answer holds, or null when the shape is not one we know. */
export function resultCount(raw: unknown): number | null {
  const body = asRecord(asRecord(raw)?.response)?.body;
  if (Array.isArray(body)) return body.length;
  const list = asRecord(body)?.data ?? asRecord(body)?.results;
  return Array.isArray(list) ? list.length : null;
}

/** The search calls in a receipt, in call order. Lookups of one post or one account are not searches. */
export function buildSearches(receipt: Receipt, raws: Record<string, unknown>): SearchLine[] {
  const lines: SearchLine[] = [];
  for (const call of receipt.calls) {
    if (call.subnet !== "desearch" && call.subnet !== "data_universe") continue;
    let platform: string;
    let query: string;
    let start: string | null = null;
    let end: string | null = null;
    if (call.subnet === "desearch") {
      let url: URL;
      try {
        url = new URL(call.request.url);
      } catch {
        continue;
      }
      // GET /twitter and GET /web ask in the query string; POST /search, the dated web index, asks in its body.
      const asked = url.pathname === "/search" ? asRecord(call.request.body) : Object.fromEntries(url.searchParams);
      const text = (k: string) => (typeof asked?.[k] === "string" ? (asked[k] as string) : null);
      const q = text("query");
      if (!q || !["/twitter", "/web", "/search"].includes(url.pathname)) continue;
      platform = url.pathname === "/twitter" ? "X" : "Web";
      query = q;
      start = text("start_date");
      end = text("end_date");
    } else {
      const body = asRecord(call.request.body);
      if (!body || !Array.isArray(body.keywords)) continue;
      const words = body.keywords.filter((k): k is string => typeof k === "string");
      const subreddit = words.find((k) => k.startsWith("r/"));
      platform = body.source === "Reddit" ? (subreddit ? `Reddit, ${subreddit}` : "Reddit") : "X";
      query = words.filter((k) => !k.startsWith("r/")).join(" ");
      start = typeof body.start_date === "string" ? body.start_date : null;
      end = typeof body.end_date === "string" ? body.end_date : null;
    }
    const from = formatDay(start);
    const to = formatDay(end);
    const count = resultCount(raws[call.call_id]);
    const noun = platform === "Web" ? "result" : "post";
    let outcome: string;
    if (call.outcome !== "ok") outcome = `failed (${call.outcome.replace(/_/g, " ")})`;
    else if (count === null) outcome = "answered";
    else outcome = `${count} ${noun}${count === 1 ? "" : "s"}`;
    lines.push({
      callId: call.call_id,
      platform,
      source: subnetName(call.subnet) ?? call.subnet,
      endpoint: call.endpoint,
      dates: from && to ? `${from} to ${to}` : "any date",
      query,
      outcome,
      start,
      end,
    });
  }
  return lines.sort(
    (a, b) =>
      a.platform.localeCompare(b.platform) ||
      a.source.localeCompare(b.source) ||
      a.query.localeCompare(b.query) ||
      (Date.parse(b.start ?? "") || 0) - (Date.parse(a.start ?? "") || 0) ||
      a.callId.localeCompare(b.callId),
  );
}

/** One group per platform, subnet and query, each window labelled the way the receipt names it ("1d", "365d"). */
export function groupSearches(lines: readonly SearchLine[], windows: readonly { label: string; start: string }[]): SearchGroup[] {
  const windowOf = (line: SearchLine) => {
    const t = Date.parse(line.start ?? "");
    return windows.find((w) => Date.parse(w.start) === t);
  };
  const groups: SearchGroup[] = [];
  for (const line of lines) {
    const known = windowOf(line);
    // The dated web search covers all the windows at once, up to the day before the post.
    const after = !known && line.start !== null && line.platform !== "Web";
    let g = groups.find((x) => x.platform === line.platform && x.source === line.source && x.query === line.query && x.after === after);
    if (!g) {
      g = { platform: line.platform, source: line.source, query: line.query, after, windows: [] };
      groups.push(g);
    }
    g.windows.push({ callId: line.callId, label: known?.label ?? line.dates, outcome: line.outcome, endpoint: line.endpoint });
  }
  return groups.sort((a, b) => Number(a.after) - Number(b.after));
}

const UNSENT_BECAUSE = {
  per_window_limit: "to stay inside the per-window search budget",
  deadline: "because the search step ran out of time",
  no_adapter: "because Desearch is not set up on this server",
} as const;

/** One sentence per reason a query Chutes wrote was never sent. */
export function unsentLines(receipt: Receipt): string[] {
  const lines: string[] = [];
  for (const reason of ["per_window_limit", "deadline", "no_adapter"] as const) {
    const n = receipt.searched.queries_unsent.filter((u) => u.reason === reason).length;
    if (n > 0) lines.push(`${n === 1 ? "1 query was" : `${n} queries were`} not sent, ${UNSENT_BECAUSE[reason]}.`);
  }
  return lines;
}

const SMALL_NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

/** What an offline receipt tells the reader about its data, from the receipt alone. Null for a live receipt. */
export function sampleBannerText(receipt: Receipt): string | null {
  if (!receipt.fixture) return null;
  const recorded = receipt.fixture_kinds.includes("recorded");
  const handWritten = receipt.fixture_kinds.includes("hand_written");
  const made = receipt.copies.filter((c) => c.image_note).length;
  const parts = [sampleBannerStart(receipt.fixture_kinds)];
  if (recorded && handWritten) parts.push("Some are earlier recordings of real subnet calls.");
  parts.push(
    receipt.searched.candidates.compared > 0
      ? "Our image matching ran for real, on this server, on real photographs."
      : "No candidate came back, so no image was compared.",
  );
  if (made > 0) {
    parts.push(`${SMALL_NUMBERS[made] ?? made} ${made === 1 ? "copy below is" : "copies below are"} marked as made by us, from one real public-domain scan, to stand in for re-uploads.`);
  }
  return parts.join(" ");
}

/** Everything the page renders for a finished receipt, built once from the receipt. */
export type ReceiptModel = { list: ListRow[]; searches: SearchLine[]; headline: Headline };

export function buildModel(receipt: Receipt, raws: Record<string, unknown>): ReceiptModel {
  return { list: buildList(receipt), searches: buildSearches(receipt, raws), headline: headline(receipt) };
}

/** The call ids a reader can open from the page: every row's calls, plus every search line. */
export function reachableCallIds(model: ReceiptModel): Set<string> {
  return new Set([...model.list.flatMap((row) => row.callIds), ...model.searches.map((s) => s.callId)]);
}

/** The honest speed line. Offline subnet answers have no real timing, so only the local matcher is timed. */
export function timingLine(receipt: Receipt): string | null {
  if (!receipt.fixture) return `Finished in ${(receipt.timings.total_ms / 1000).toFixed(1)} s.`;
  const verify = receipt.timings.steps.find((s) => s.step === "verify");
  if (!verify || receipt.searched.candidates.compared === 0 || verify.duration_ms <= 0) return null;
  return `Image matching took ${(verify.duration_ms / 1000).toFixed(1)} s on this server. The subnet answers are offline, so no total time is shown.`;
}

/** The receipt drawn as a line: the earliest confirmed copy at the top, later confirmed copies below it, the traced post at the bottom. */
export type Upstream = {
  headwater: ListRow | null;
  /** Confirmed copies other than the earliest, oldest first. */
  between: ListRow[];
  traced: ListRow;
  /** Candidates the matcher rejected or never compared: shown off the line. */
  setAside: ListRow[];
  describe: ListRow;
  drift: ListRow;
  amplifiers: ListRow;
};

export function upstream(receipt: Receipt, list: readonly ListRow[]): Upstream {
  const byKey = (key: string) => list.find((r) => r.key === key)!;
  const postedAt = new Map(receipt.copies.map((c) => [c.copy_id, Date.parse(c.posted_at ?? "")]));
  const time = (row: ListRow) => postedAt.get(row.key) ?? Number.NaN;
  const copyKeys = new Set(receipt.copies.map((c) => c.copy_id));
  const copies = list.filter((r) => copyKeys.has(r.key));
  const confirmed = copies.filter((r) => !r.rejected);
  return {
    headwater: confirmed.find((r) => r.isHeadwater) ?? null,
    between: confirmed
      .filter((r) => !r.isHeadwater)
      .sort((a, b) => (Number.isNaN(time(a)) ? 1 : Number.isNaN(time(b)) ? -1 : time(a) - time(b))),
    traced: byKey("viral_post"),
    setAside: copies.filter((r) => r.rejected),
    describe: byKey("describe"),
    drift: byKey("drift"),
    amplifiers: byKey("amplifiers"),
  };
}

/** Candidates that got no verdict, under the reason they share. */
export type NotCompared = {
  /** "The image could not be loaded." Carries the full detail when every row gives the same one. */
  reason: string;
  /** Each row's own reason says more than the shared one. */
  varies: boolean;
  rows: ListRow[];
};

/**
 * Splits the set-aside rows: the ones our image match rejected, which are evidence, and the ones it never compared,
 * which are grouped by reason so a search that found a hundred posts reads as one line until it is opened.
 */
export function splitSetAside(rows: readonly ListRow[]): { rejected: ListRow[]; notCompared: NotCompared[] } {
  const rejected: ListRow[] = [];
  const groups = new Map<string, ListRow[]>();
  for (const row of rows) {
    if (row.state === "result") {
      rejected.push(row);
      continue;
    }
    // "Not compared: the image could not be loaded (host x refused)." groups under "the image could not be loaded".
    const key = (row.reason ?? "No reason was recorded").replace(/^Not compared:\s*/, "").replace(/\s*\(.*\)/, "").replace(/\.$/, "");
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  return {
    rejected,
    notCompared: [...groups].map(([key, list]) => {
      const varies = new Set(list.map((r) => r.reason)).size > 1;
      return { reason: varies ? `${upper(key)}.` : upper((list[0].reason ?? `${key}.`).replace(/^Not compared:\s*/, "")), varies, rows: list };
    }),
  };
}

/** Web pages the index dates before the post, and the search that found them. Null when none came back. */
export function datedPages(receipt: Receipt): { row: ListRow; pages: { title: string; link: string; site: string; day: string }[] } | null {
  const pages: { title: string; link: string; site: string; day: string }[] = [];
  const callIds: string[] = [];
  for (const lead of receipt.web_leads) {
    const day = formatDay(lead.published_date);
    if (!day || !/^https?:\/\//i.test(lead.link)) continue;
    let site: string;
    try {
      site = new URL(lead.link).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    pages.push({ title: lead.title, link: lead.link, site, day });
    if (!callIds.includes(lead.call_id)) callIds.push(lead.call_id);
  }
  if (pages.length === 0) return null;
  return {
    pages,
    row: {
      key: "web_pages",
      title: "Earlier web pages",
      platform: "Web",
      source: subnetName("desearch"),
      state: "result",
      said: null,
      who: null,
      when: null,
      match: null,
      reason: null,
      details: pages.flatMap((p) => [p.title, p.link]),
      callIds,
      isHeadwater: false,
      rejected: false,
    },
  };
}

/** "Then" and "now" for the answer: the drift quotes that were found word for word, else the two full captions. */
export function thenAndNow(receipt: Receipt): { then: string | null; now: string | null; quoted: boolean } {
  const quote = (side: "headwater" | "viral") => receipt.drift.quotes.find((q) => q.side === side && q.verified)?.text ?? null;
  const thenQuote = quote("headwater");
  const nowQuote = quote("viral");
  if (thenQuote && nowQuote) return { then: thenQuote, now: nowQuote, quoted: true };
  const head = receipt.copies.find((c) => c.copy_id === receipt.headwater.copy_id);
  return { then: head?.caption ?? null, now: receipt.viral_post.caption, quoted: false };
}

/** True when the input led to a post; false for an image with no post behind it. */
export const tracesPost = (receipt: Pick<Receipt, "input" | "viral_post">): boolean =>
  receipt.input.kind === "x_url" || receipt.input.kind === "reddit_url" || Boolean(receipt.viral_post.url);

/** One searched window, oldest first: the dates it covered and what the searches in it returned. */
export type WindowLine = {
  label: string;
  from: string | null;
  to: string | null;
  searches: number;
  results: number;
  failed: number;
  /** The platforms and subnets this window's calls went to, "X, Reddit · SN22, SN13"; null when it had none. */
  via: string | null;
  /** The window's search calls, in the search list's order, so its line can open them. */
  callIds: string[];
};

/** The id of the first search-list entry for a window; the window stop links to it. */
export const searchAnchor = (windowLabel: string) => `search-${windowLabel.replace(/\s+/g, "-")}`;

const unique = (xs: string[]) => [...new Set(xs)];

/** "X, Reddit · SN22, SN13", from the searches themselves, in the order they were made. */
export function viaLine(searches: readonly Pick<SearchLine, "platform" | "source">[]): string | null {
  if (searches.length === 0) return null;
  const subnets = unique(searches.map((s) => /^SN\d+/.exec(s.source)?.[0] ?? s.source));
  return `${unique(searches.map((s) => s.platform.replace(/,.*$/, ""))).join(", ")} · ${subnets.join(", ")}`;
}

export function windowLines(receipt: Receipt, searches: readonly SearchLine[]): WindowLine[] {
  return [...receipt.searched.windows]
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .map((w) => {
      const inWindow = searches.filter((s) => s.platform !== "Web" && s.start !== null && Date.parse(s.start) === Date.parse(w.start));
      return {
        label: w.label,
        from: formatDay(w.start),
        to: formatDay(w.end),
        searches: inWindow.length,
        results: inWindow.reduce((n, s) => n + (Number.parseInt(s.outcome, 10) || 0), 0),
        failed: inWindow.filter((s) => s.outcome.startsWith("failed")).length,
        via: viaLine(inWindow),
        callIds: inWindow.map((s) => s.callId),
      };
    });
}

/**
 * The offline banner's first, always-visible sentence. It depends only on how the fixtures were made, which the
 * stream says on its first event, so the same words show from the first frame to the finished receipt. The rest of
 * the banner sits behind "What runs offline".
 */
export function sampleBannerLead(fixtureKinds: readonly string[]): string {
  const answers = fixtureKinds.includes("hand_written")
    ? "Search results and model answers are written by hand"
    : "Subnet answers are earlier recordings of real calls";
  return `${answers}; our image matching runs for real on whatever they return.`;
}

/** The disclosure's text before the receipt exists: the same first sentence {@link sampleBannerText} opens with. */
export function sampleBannerStart(fixtureKinds: readonly string[]): string {
  return fixtureKinds.includes("hand_written")
    ? "No subnet was called. The search results and model answers in this trace were written by hand, following each subnet's API documentation; they are not real subnet responses."
    : "No subnet was called. The subnet answers in this trace are earlier recordings of real subnet calls.";
}

export const DEMO_IMAGE_ROUTE = "/api/demo-image";

/**
 * Where the page loads a post's image from. An offline receipt's media URLs are invented, so they are served
 * from the demo-image route by reference; a live receipt shows the subnet's own `media_url` (http(s) only).
 */
export function imageSrc(receipt: Pick<Receipt, "fixture">, mediaUrl: string | null | undefined): string | null {
  if (!mediaUrl) return null;
  if (receipt.fixture) return `${DEMO_IMAGE_ROUTE}?media=${encodeURIComponent(mediaUrl)}`;
  return /^https?:\/\//i.test(mediaUrl) ? mediaUrl : null;
}

/**
 * The traced image. An upload shows the browser's own copy whenever it has one: an offline trace serves bundled
 * images by hash, and an upload that is not byte for byte one of them would otherwise show an empty box. Else the
 * post's media, else the bundled image by hash.
 */
export function tracedImageSrc(receipt: Pick<Receipt, "fixture" | "viral_post" | "input">, uploadUrl: string | null): string | null {
  const upload = receipt.input.kind === "image_upload";
  if (upload && uploadUrl && /^blob:/.test(uploadUrl)) return uploadUrl;
  const fromPost = imageSrc(receipt, receipt.viral_post.media_url);
  if (fromPost) return fromPost;
  if (receipt.input.kind !== "image_upload") return null;
  return receipt.fixture ? `${DEMO_IMAGE_ROUTE}?sha256=${receipt.input.sha256}` : null;
}

/** A caption split around the words a drift quote verified in it, or null when they are not in it word for word. */
export function splitMark(text: string | null, mark: string | null): [string, string, string] | null {
  if (!text || !mark) return null;
  const at = text.indexOf(mark);
  return at < 0 ? null : [text.slice(0, at), mark, text.slice(at + mark.length)];
}

type CallForLabel = { call_id: string; endpoint: string; request: { url: string; body?: unknown } };

/**
 * The visible name of each raw link: the real method and path ("GET /twitter/user/posts"). When two calls on
 * one row share a path, each gets what tells it apart: its date window ("30d", "after"), else its query or account.
 */
export function callLabels(calls: readonly CallForLabel[], windows: readonly { label: string; start: string }[]): Map<string, string> {
  const describe = (call: CallForLabel) => {
    let start: string | null = null;
    let query: string | null = null;
    let user: string | null = null;
    try {
      const url = new URL(call.request.url);
      start = url.searchParams.get("start_date");
      query = url.searchParams.get("query");
      user = url.searchParams.get("username");
    } catch {
      // not a URL; fall through to the body
    }
    const body = asRecord(call.request.body);
    if (body) {
      if (typeof body.start_date === "string") start = body.start_date;
      if (Array.isArray(body.keywords)) query = body.keywords.filter((k): k is string => typeof k === "string" && !k.startsWith("r/")).join(" ") || null;
      if (Array.isArray(body.usernames) && typeof body.usernames[0] === "string") user = body.usernames[0];
    }
    const window = start ? (windows.find((w) => Date.parse(w.start) === Date.parse(start!))?.label ?? "after") : null;
    return [window, query ? `“${query}”` : null, user];
  };
  const labels = new Map<string, string>();
  const byEndpoint = new Map<string, CallForLabel[]>();
  for (const call of calls) byEndpoint.set(call.endpoint, [...(byEndpoint.get(call.endpoint) ?? []), call]);
  for (const [endpoint, group] of byEndpoint) {
    const base = endpoint.startsWith("local:") ? "local record" : endpoint;
    if (group.length === 1) {
      labels.set(group[0].call_id, base);
      continue;
    }
    const parts = group.map(describe);
    const pick = [0, 1, 2].find((i) => new Set(parts.map((p) => p[i])).size === group.length && parts.every((p) => p[i]));
    group.forEach((call, n) => labels.set(call.call_id, `${base} · ${pick === undefined ? `${n + 1} of ${group.length}` : parts[n][pick]}`));
  }
  return labels;
}
