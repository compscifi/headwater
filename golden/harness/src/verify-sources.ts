/**
 * Re-fetches every fact-check URL in the golden set and checks that it still
 * answers 200 and still contains each `verified_by` quote verbatim (after
 * whitespace and typographic-quote normalisation). Exits 1 on any failure.
 *
 *   npm run verify-sources
 */
import { loadGoldenSet } from "./load.js";
import { containsQuote, htmlToText } from "./text.js";

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

async function fetchText(url: string): Promise<{ status: number; text: string }> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
  return { status: res.status, text: htmlToText(await res.text()) };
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
  let failures = 0;
  for (const [url, quotes] of quotesByUrl) {
    try {
      const { status, text } = await fetchText(url);
      const missing = quotes.filter((q) => !containsQuote(text, q));
      const ok = status === 200 && missing.length === 0;
      if (!ok) failures++;
      console.log(`${ok ? "ok  " : "FAIL"} ${status} ${quotes.length} quote(s) ${url}`);
      for (const q of missing) console.log(`       missing: "${q}"`);
    } catch (err) {
      failures++;
      console.log(`FAIL ---  ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`\n${quotesByUrl.size - failures}/${quotesByUrl.size} pages ok`);
  if (failures) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
