/**
 * Re-fetches every fact-check page in the golden set and checks two things. Exits 1 on any failure.
 * 1. Each page still answers 200 and still contains each `verified_by` quote verbatim (after
 *    whitespace and typographic-quote normalisation).
 * 2. Each cited post, archive and trace-input URL is still cited: its ID (`citationId`) appears
 *    in the HTML of at least one of that case's fact-check pages.
 *
 *   npm run verify-sources
 */
import { loadGoldenSet } from "./load.js";
import { type GoldenCase, waybackStamp } from "./schema.js";
import { citationId, containsQuote, htmlToText } from "./text.js";

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

interface Page {
  status: number;
  html: string;
  text: string;
}

async function fetchPage(url: string): Promise<Page> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
  const html = await res.text();
  return { status: res.status, html, text: htmlToText(html) };
}

/** URLs a case says its fact checks cite: posts, archives, references and the trace input. Negatives cite nothing. */
function citedUrls(c: GoldenCase): string[] {
  if (c.category === "negative_proxy") return [];
  const posts = [c.viral_post, c.expected_earliest, c.earliest_on_covered_platforms].flatMap((p) =>
    p?.url && p.url_status && p.url_status !== "not_public" ? [p.url] : [],
  );
  const trace = c.trace_input.kind === "text" ? [] : [c.trace_input.url];
  return [...new Set([...posts, ...c.media.reference_urls, ...trace])];
}

async function main(): Promise<void> {
  const set = loadGoldenSet();
  const quotesByUrl = new Map<string, string[]>();
  for (const c of set.cases) {
    for (const fc of c.factcheck_urls) quotesByUrl.set(fc.url, quotesByUrl.get(fc.url) ?? []);
    for (const q of c.verified_by) quotesByUrl.set(q.url, [...(quotesByUrl.get(q.url) ?? []), q.quote]);
  }

  const fetchedAt = new Date().toLocaleString("sv-SE", { timeZone: "America/Los_Angeles" });
  console.log(`Checking ${quotesByUrl.size} pages at ${fetchedAt} PT\n`);
  const pages = new Map<string, Page>();
  let failures = 0;
  for (const [url, quotes] of quotesByUrl) {
    try {
      const page = await fetchPage(url);
      pages.set(url, page);
      const missing = quotes.filter((q) => !containsQuote(page.text, q));
      const ok = page.status === 200 && missing.length === 0;
      if (!ok) failures++;
      console.log(`${ok ? "ok  " : "FAIL"} ${page.status} ${quotes.length} quote(s) ${url}`);
      for (const q of missing) console.log(`       missing: "${q}"`);
    } catch (err) {
      failures++;
      console.log(`FAIL ---  ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`\n${quotesByUrl.size - failures}/${quotesByUrl.size} pages ok\n`);

  console.log("Citations: each cited URL's ID must appear in one of its case's fact-check pages\n");
  let citations = 0;
  let uncited = 0;
  for (const c of set.cases) {
    const html = c.factcheck_urls.map((fc) => pages.get(fc.url)?.html ?? "").join("\n");
    const decoded = htmlToText(html.replace(/<a\b[^>]*href="([^"]*)"[^>]*>/gi, " $1 "));
    for (const url of citedUrls(c)) {
      citations++;
      const id = citationId(url);
      const found = html.includes(id) || decoded.includes(id) || html.includes(encodeURIComponent(id));
      if (!found) {
        uncited++;
        console.log(`FAIL ${c.id}: ${id} (${url}) is not on any of its fact-check pages`);
      }
    }
  }
  console.log(`${citations - uncited}/${citations} cited URLs found on their fact-check pages`);

  console.log("\nTarget sources: each scoring.target_source_url must be linked on a fact-check page, and a Wayback stamp must equal target_date\n");
  let sources = 0;
  let badSources = 0;
  for (const c of set.cases) {
    const url = c.scoring.target_source_url;
    if (!url) continue;
    sources++;
    const html = c.factcheck_urls.map((fc) => pages.get(fc.url)?.html ?? "").join("\n");
    const onPage = html.includes(url) || html.includes(url.replaceAll("&", "&amp;"));
    const stamp = waybackStamp(url);
    const stampOk = stamp === null || stamp === c.scoring.target_date;
    if (!onPage || !stampOk) badSources++;
    console.log(`${onPage && stampOk ? "ok  " : "FAIL"} ${c.id}: ${url}${onPage ? "" : " (not on the fact-check page)"}${stampOk ? "" : ` (stamp ${stamp} is not target_date ${c.scoring.target_date})`}`);
  }
  console.log(`${sources - badSources}/${sources} target sources ok`);
  if (failures || uncited || badSources) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
