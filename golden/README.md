# Golden set

Public, already-debunked cases with a known earliest copy, used to measure how often Headwater's trace actually reaches it. The harness in `harness/` runs the real pipeline on each case and records the result. Nothing here is a mock: when the pipeline is not wired up, the harness refuses to run, and `--dry-run` only validates the set and prints the plan.

| File | What it is |
| --- | --- |
| `golden-set.json` | 16 fact-checked cases and 2 negative proxies |
| `schema.json` | JSON Schema for the set, generated from `harness/src/schema.ts` (`npm run emit-schema`) |
| `chips.json` | 6 cases recommended as demo chips |
| `harness/` | The runner, scoring, source re-verification and tests |
| `results/` | One `<timestamp>.json` and `<timestamp>.md` per real run |

No media is stored in the repo. Cases link to the posts and archives that hold the images.

## How cases were chosen

- **Source:** fact checks from Snopes, Lead Stories, Full Fact, PolitiFact, AAP FactCheck and EBU Spotlight. AFP, Reuters and AP Fact Check refused automated fetches (403/401), so no case depends on them.
- **Bar for inclusion:** the fact check names or links an earlier copy, or dates the original, in a sentence we could quote. Every case carries that sentence in `verified_by` (25 words or fewer), and `npm run verify-sources` re-fetches each page and checks the sentence is still there verbatim.
- **Recency:** we don't yet know how far back Desearch (SN22) and Data Universe (SN13) return posts; Gate 0 will measure it. So the set leans toward 2025–2026 and keeps a few 2023 classics as depth probes. Each case has a `subnet_depth_note`.
- **Unknowns stay null.** No URL, date or caption was guessed. Fields we could not confirm ourselves are listed in each case's `unverified_fields`.
- **X posts were not fetched** (X needs a login). X URLs are the ones the fact checks cite. Their dates come from the status ID, which encodes the post time (`date_source: "x_snowflake_id"`).

## Categories

| Category | What it tests | Cases |
| --- | --- | --- |
| `ai_label_lost` | The first poster or tool marked it as AI or parody (caption, subreddit, watermark, page name) and the label fell off on reshares | pope-puffer-2023, trump-arrest-higgins-2023, hollywood-sign-grok-2025, trump-1300-check-2024, tel-aviv-missiles-ai-2025, malibu-1965-ai-2026 |
| `ai_presented_as_real` | AI image with no known labelled origin; tests how close the trace gets | pentagon-explosion-2023, helene-girl-puppy-2024, gaza-flooded-tents-ai-2026 |
| `recycled_old_photo` | A real (or older) image from an earlier event posted as new, including rotations and crops | milton-space-maysak-2024, super-bowl-middle-fingers-2025, utk-rally-crowd-2026, iran-retribution-photo-2026 |
| `caption_drift` | The same media with a changed claim | salvador-prison-cecot-2025, atomic-shadow-nagasaki-2025, hegseth-oval-office-ai-2026 |
| `negative_proxy` | A fresh public photo; the right answer is "no earlier copy found in the searched window" | negative-commons-taitung-scale-2026, negative-commons-clipper-card-2026 |

Three cases have their earliest copy on a platform Headwater does not search (Facebook for tel-aviv, malibu and the 2025 utk copy). They check that the receipt names the gap instead of guessing. Three have a Reddit copy as the earliest covered copy: pope-puffer-2023, trump-1300-check-2024 and hegseth-oval-office-ai-2026.

## Case list

| Case | Category | Fact check | Expected earliest (platform, date) | Scored against |
| --- | --- | --- | --- | --- |
| pope-puffer-2023 | ai_label_lost | Snopes, Full Fact | Reddit r/midjourney, 2023-03-24 | Reddit, exact (day) |
| trump-arrest-higgins-2023 | ai_label_lost | Lead Stories | X @EliotHiggins, 2023-03-20 | X, exact |
| hollywood-sign-grok-2025 | ai_label_lost | Full Fact, AAP, EBU Spotlight | X @private_acct_51, 2025-01-07 | X, exact |
| pentagon-explosion-2023 | ai_presented_as_real | Lead Stories, Snopes | X @private_acct_10, 2023-05-22 (earliest cited) | X, upper bound |
| helene-girl-puppy-2024 | ai_presented_as_real | Snopes, Lead Stories, Full Fact, PolitiFact | Web (patriots.win), 2024-10-03 | Web, upper bound |
| trump-1300-check-2024 | ai_label_lost | Snopes | Reddit r/EnoughTrumpSpam, before 2024-10-13 | Reddit, upper bound |
| tel-aviv-missiles-ai-2025 | ai_label_lost | Snopes, Lead Stories | Facebook, 2025-06-13 (X copy 2025-06-17) | X, upper bound |
| milton-space-maysak-2024 | recycled_old_photo | Snopes | Web (NASA), 2015-04-01 | Web, exact |
| super-bowl-middle-fingers-2025 | recycled_old_photo | Snopes | Unknown; photo taken 2023-09-09 | Event date |
| salvador-prison-cecot-2025 | caption_drift | Snopes | Web (press office), 2020-04-25 | Web, exact |
| atomic-shadow-nagasaki-2025 | caption_drift | Snopes | Web blog, October 2009 | Web, upper bound |
| utk-rally-crowd-2026 | recycled_old_photo | Lead Stories | Facebook 2025-03-13; X 2026-02-27 | X, upper bound |
| hegseth-oval-office-ai-2026 | caption_drift | Snopes | YouTube 2025-12-04; Reddit 2025-12-05 | Reddit, exact |
| iran-retribution-photo-2026 | recycled_old_photo | Lead Stories | Web (Getty), 2025-06-15 | Web, exact |
| malibu-1965-ai-2026 | ai_label_lost | Lead Stories | Facebook, 2026-09-30 | Nothing earlier on covered platforms |
| gaza-flooded-tents-ai-2026 | ai_presented_as_real | Snopes | Unknown (X copy 2026-11-06) | Recorded, not scored |
| negative-commons-taitung-scale-2026 | negative_proxy | — | Commons upload 2026-12-06 | Nothing earlier |
| negative-commons-clipper-card-2026 | negative_proxy | — | Commons upload 2026-12-06 | Nothing earlier |

## The negative case

The plan calls for a fresh photo we take and post ourselves. Posting anything publicly is a human decision, so it has not been done. Until then, two CC0 "own work" photos uploaded to Wikimedia Commons on 6 Dec 2026 stand in for it. Their upload time and file hash come from the Commons API. Caveats:

- The photographer may have posted the same photo elsewhere first, and Commons mirrors appear quickly. We checked neither.
- The Clipper card is a mass-produced object, so other people's photos of the same card probably exist on Reddit and X. That is deliberate. A pass means the local matcher rejected look-alikes rather than "matching" them.

## What the harness records

For each case the harness passes only `trace_input` (a post URL, image URL or text) to the pipeline's `trace()` and never the expected answer. It records:

- **Trace hit rate.** A hit means the earliest copy Headwater confirms is older than the input and is dated no later than the known earliest copy plus a tolerance. The tolerance is at most N days (`--tolerance-days`, default 7) and never more than half the time between the known earliest copy and the input, so a hit is always closer to the origin than to the viral post. Errors and timeouts count as misses. A copy older than the known earliest still counts as a hit and is flagged for review. `event_date` cases accept any copy dated within the tolerance after the date the photo was taken.
- **Time gap.** Days from the known earliest copy to the copy found; negative means Headwater found something older.
- **Honest negatives.** `nothing_earlier` cases pass only when no older copy is reported.
- **Receipt.** The full receipt is stored per case in the results JSON, including each row's `{platform, subnet, netuid, call_id, raw_response_url}`.
- **Cost per receipt.** The sum of `cost_usd` over the receipt's calls, where Desearch reports it in `X-Desearch-Cost-Usd`. Calls that report no cost are counted, not estimated.
- **Latency.** Wall-clock time per receipt measured by the harness, reported as p50, p95 and max (the target is p95 under 45 s).

`origin_unknown` cases are run and recorded for human review but left out of the hit rate.

## Running it

```sh
cd golden/harness
npm install
npm test                 # schema conformance, https URLs, quote length, chip ids, scoring rules
npm run dry-run          # validate and print the plan; calls nothing
npm run verify-sources   # re-fetch every fact check and check each quote is still there
npm run golden -- --trace-module ../../core [--only id,id] [--tolerance-days 7] [--timeout-ms 120000]
```

The trace module must export `trace(input, { signal }) => Promise<Receipt>`. `harness/src/receipt.ts` defines the fields the harness reads.

## Caveats

- Recall is limited to what the subnets have indexed. A miss can mean the subnet never held the post, not that the trace logic failed. Gate 0's depth measurement should be read next to every run.
- Headwater does not search Facebook, Instagram, TikTok or Telegram (or Threads, YouTube and Truth Social, which some cases touch). A first copy on those platforms is reported as not found.
- Deleted posts (`url_status: "cited_deleted"`) and archive-only links may fail to ingest. Two cases (salvador-prison-cecot-2025, iran-retribution-photo-2026) use text input because no live public post with the image is cited. They should switch to an image input once a public copy is confirmed.
- Fact checks establish the earliest copy they found, not necessarily the true first upload. Several scoring targets are upper bounds for that reason.
- The set is 16 cases. The plan's ~60-artifact set, including our own transformed copies (crops, borders, screenshots), is still to build.
