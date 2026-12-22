# Golden set

Public, already-debunked cases with a known earliest copy, used to measure how often Headwater's trace actually reaches it. The harness in `harness/` runs the real pipeline on each case and records the result. Nothing here is a mock: when the pipeline is not wired up, the harness refuses to run, and `--dry-run` only validates the set and prints the plan.

**Status: the harness is ready; the hit rate is not yet measured.** A counted run needs the Desearch, Macrocosmos and Chutes keys with enough credit for the whole set, so no live run of this set has been made. No figure from a fixture rehearsal is a result, and none is quoted anywhere.

| File | What it is |
| --- | --- |
| `golden-set.json` | 32 fact-checked cases and 8 negative proxies |
| `schema.json` | JSON Schema for the set, generated from `harness/src/schema.ts` (`npm run emit-schema`) |
| `chips.json` | 6 demo chips (5 traces and the fresh photo), all from the tuning split, all provisional until they hit in a live run. The web app reads this file and keeps no list of real posts of its own; `web/src/data/chips.json` holds only the two sample scenarios. A provisional chip is never runnable in the web app, even with keys. "Chip links are server-only" below is the rule the web app follows. |
| `harness/` | The runner, scoring, source re-verification and tests |
| `results/` | One `<run_id>.json` and `<run_id>.md` per run, each case's result under `<run_id>/cases/` as soon as it finishes, and the raw subnet responses under `<run_id>/raw/` |

No media is stored in the repo. Cases link to the posts and archives that hold the images.

## How cases were chosen

- **Source:** fact checks from Snopes, Lead Stories, Full Fact, PolitiFact, AAP FactCheck and EBU Spotlight. AFP, Reuters and AP Fact Check refused automated fetches (403/401), so no case depends on them.
- **Bar for inclusion:** the fact check names or links an earlier copy, or dates the original, in a sentence we could quote. Every case carries that sentence in `verified_by` (25 words or fewer), and `npm run verify-sources` re-fetches each page and checks the sentence is still there verbatim.
- **Recency:** we don't yet know how far back Desearch (SN22) and Data Universe (SN13) return posts; Gate 0, our first check of the live APIs, will measure it. So the set leans toward 2025–2026 and keeps a few 2023 classics as depth probes. Each case has a `subnet_depth_note`.
- **Unknowns stay null.** No URL, date or caption was guessed. Fields we could not confirm ourselves are listed in each case's `unverified_fields`.
- **X posts were not fetched** (X needs a login). X URLs are the ones the fact checks cite. Their dates come from the status ID, which encodes the post time (`date_source: "x_snowflake_id"`).

## Categories

| Category | What it tests | Cases |
| --- | --- | --- |
| `ai_label_lost` | The first poster or tool marked it as AI or parody (caption, subreddit, watermark, page name) and the label fell off on reshares | pope-puffer-2023, trump-arrest-higgins-2023, trump-1300-check-2024, tel-aviv-missiles-ai-2025, malibu-1965-ai-2026, epstein-tel-aviv-reddit-ai-2026, mamdani-epstein-meme-ai-2026, thomas-clark-smile-ai-frame-2026, trump-jfk-gandhi-jesus-satire-2026, giant-centipede-runway-video-2024, harris-rally-crowd-parody-ai-2024, turkey-protest-pikachu-batman-ai-2025 |
| `ai_presented_as_real` | AI image with no known labelled origin; tests how close the trace gets | pentagon-explosion-2023, helene-girl-puppy-2024, hollywood-sign-grok-2025, gaza-flooded-tents-ai-2026 |
| `recycled_old_photo` | A real (or older) image from an earlier event posted as new, including rotations and crops | milton-space-maysak-2024, super-bowl-middle-fingers-2025, utk-rally-crowd-2026, iran-retribution-photo-2026, kuwait-oil-fires-1991-nasa-2026, myanmar-cracked-road-2011-2025, elfath-messi-photo-2022-2026, colorized-1944-school-prayer-iwm-2026, edinburgh-castle-argentine-flags-2026, netanyahu-idf-handshake-2018-2026 |
| `caption_drift` | The same media with a changed claim. The receipt's drift row is recorded for review; drift is not scored yet. | salvador-prison-cecot-2025, atomic-shadow-nagasaki-2025, hegseth-oval-office-ai-2026, wwi-horse-head-formation-loc-2024, sea-monster-promachoteuthis-2007-2025, kid-rock-pentagon-miscaptioned-2026 |
| `negative_proxy` | A fresh public photo; the right answer is "no earlier copy found in the searched window" | negative-commons-taitung-scale-2026, negative-commons-clipper-card-2026, negative-commons-mongoose-pup-2026, negative-commons-nio-et5-2026, negative-commons-optus-stadium-2026, negative-commons-tofinho-beach-2026, negative-commons-perth-aed-2026, negative-commons-okazaki-ginkgo-2026 |

Four cases have their known origin on a platform Headwater does not search: Facebook for tel-aviv, malibu and utk, and YouTube for hegseth. For each, the harness checks that the receipt's `searched.not_covered` names that platform and reports the result per case. This check is reported separately and does not change the hit rate. Three have a Reddit copy as the earliest covered copy: pope-puffer-2023, trump-1300-check-2024 and hegseth-oval-office-ai-2026.

## Case list

| Case | Category | Fact check | Expected earliest (platform, date) | Scored against |
| --- | --- | --- | --- | --- |
| pope-puffer-2023 | ai_label_lost | Snopes, Full Fact, CBS News (date) | Reddit r/midjourney, 2023-03-24 | Reddit, exact (day) |
| trump-arrest-higgins-2023 | ai_label_lost | Lead Stories | X @EliotHiggins, 2023-03-20 | X, exact |
| hollywood-sign-grok-2025 | ai_presented_as_real | Full Fact, AAP, EBU Spotlight | Not established (an X post cited by EBU predates the fire, but not shown to be the same image) | Recorded, not scored |
| pentagon-explosion-2023 | ai_presented_as_real | Lead Stories, Snopes | X post cited by Lead Stories, 2023-05-22 (earliest cited) | X, upper bound |
| helene-girl-puppy-2024 | ai_presented_as_real | Snopes, Lead Stories, Full Fact, PolitiFact | Web (patriots.win), 2024-10-03 | Web, upper bound |
| trump-1300-check-2024 | ai_label_lost | Snopes | Reddit r/EnoughTrumpSpam, before 2024-10-13 | Reddit, upper bound |
| tel-aviv-missiles-ai-2025 | ai_label_lost | Snopes, Lead Stories | Facebook, 2025-06-13 (X copy 2025-06-17) | X, upper bound |
| milton-space-maysak-2024 | recycled_old_photo | Snopes | Web (NASA), 2015-04-01 | Web, exact |
| super-bowl-middle-fingers-2025 | recycled_old_photo | Snopes | Unknown; photo taken 2023-09-09 | Event date |
| salvador-prison-cecot-2025 | caption_drift | Snopes | Web (press office), 2020-04-25 | Recorded (text input) |
| atomic-shadow-nagasaki-2025 | caption_drift | Snopes | Web blog, October 2009 | Web, upper bound |
| utk-rally-crowd-2026 | recycled_old_photo | Lead Stories | Facebook 2025-03-13; X 2026-02-27 | X, upper bound |
| hegseth-oval-office-ai-2026 | caption_drift | Snopes | YouTube 2025-12-04; Reddit 2025-12-05 | Reddit, exact |
| iran-retribution-photo-2026 | recycled_old_photo | Lead Stories | Web (Getty), 2025-06-15 | Recorded (text input) |
| malibu-1965-ai-2026 | ai_label_lost | Lead Stories | Facebook, 2026-09-30 10:30Z | Nothing earlier on covered platforms |
| gaza-flooded-tents-ai-2026 | ai_presented_as_real | Snopes | Unknown (X copy 2026-11-06) | Recorded, not scored |
| negative-commons-taitung-scale-2026 | negative_proxy | — | Commons upload 2026-12-06 | Nothing earlier |
| negative-commons-clipper-card-2026 | negative_proxy | — | Commons upload 2026-12-06 | Nothing earlier |
| epstein-tel-aviv-reddit-ai-2026 | ai_label_lost | PolitiFact, AAP FactCheck | Reddit, 2026-02-01 | Reddit, exact |
| mamdani-epstein-meme-ai-2026 | ai_label_lost | Snopes | X, 2026-01-31T15:50:35Z | X, exact |
| thomas-clark-smile-ai-frame-2026 | ai_label_lost | Lead Stories | X, 2026-06-25T15:06:21Z | X, exact |
| trump-jfk-gandhi-jesus-satire-2026 | ai_label_lost | Lead Stories | X, 2026-07-27T15:03:23Z | X, exact |
| giant-centipede-runway-video-2024 | ai_label_lost | Snopes | X, 2024-06-20T12:13:14Z | X, exact |
| kuwait-oil-fires-1991-nasa-2026 | recycled_old_photo | Lead Stories | Web, 1991-04 (photo); Wayback capture 2008-10-20 | Web, upper bound |
| myanmar-cracked-road-2011-2025 | recycled_old_photo | EBU Spotlight | Web, 2011-03-25 | Web, exact |
| elfath-messi-photo-2022-2026 | recycled_old_photo | Lead Stories | Web, 2022-12-18 | Web, exact |
| colorized-1944-school-prayer-iwm-2026 | recycled_old_photo | Lead Stories | Web, 1944 (photo); Wayback capture 2016-03-04 | Web, upper bound |
| edinburgh-castle-argentine-flags-2026 | recycled_old_photo | Lead Stories | Reddit, 2024-01-23 | Reddit, exact |
| wwi-horse-head-formation-loc-2024 | caption_drift | Snopes | Web, 1919 (photo) | Recorded, not scored |
| sea-monster-promachoteuthis-2007-2025 | caption_drift | Snopes | Web, 2007-12-31 | Web, upper bound |
| kid-rock-pentagon-miscaptioned-2026 | caption_drift | Snopes | X, 2026-04-28T01:14:04Z | X, exact |
| harris-rally-crowd-parody-ai-2024 | ai_label_lost | Lead Stories | X, 2024-08-10T17:05:36Z | X, exact |
| netanyahu-idf-handshake-2018-2026 | recycled_old_photo | Lead Stories | X, 2018-10-17T12:57:30Z | X, exact |
| turkey-protest-pikachu-batman-ai-2025 | ai_label_lost | Lead Stories | X, 2025-03-27T12:44:00Z | X, exact |
| negative-commons-mongoose-pup-2026 | negative_proxy | — | Commons upload 2026-12-07 | Nothing earlier |
| negative-commons-nio-et5-2026 | negative_proxy | — | Commons upload 2026-12-07 | Nothing earlier |
| negative-commons-optus-stadium-2026 | negative_proxy | — | Commons upload 2026-12-07 | Nothing earlier |
| negative-commons-tofinho-beach-2026 | negative_proxy | — | Commons upload 2026-12-07 | Nothing earlier |
| negative-commons-perth-aed-2026 | negative_proxy | — | Commons upload 2026-12-07 | Nothing earlier |
| negative-commons-okazaki-ginkgo-2026 | negative_proxy | — | Commons upload 2026-12-07 | Nothing earlier |

## Added 7 Dec 2026: cases chosen for subnet coverage

The newest cases were picked so the viral copy is a live X post and the earliest copy sits on X, Reddit or the open web, where Desearch or Data Universe could hold it. Each X and Reddit URL carries a `liveness` check (X: the official oEmbed endpoint, where 200 is public and 404 or 403 is gone or protected; Reddit blocks plain requests, so those read `unknown`). Candidates whose viral post was already gone were left out, because the harness cannot ingest a deleted input. Six more fresh Commons photos serve as negative proxies, two of them commonly photographed subjects (a car model, a stadium) and two everyday scenes, to probe false positives. The set's `version` stays 1 because the schema pins it.

## The negative case

The plan calls for a fresh photo we take and post ourselves. Posting anything publicly is a human decision, so it has not been done. Until then, two CC0 "own work" photos uploaded to Wikimedia Commons on 6 Dec 2026 stand in for it. Their upload time and file hash come from the Commons API.

Each proxy's `trace_input` carries its upload time as `posted_at`, and the harness passes it to core with the image URL, so core compares copies against the upload rather than the time of the run. Without it, any mirror posted after the upload but before the run would count as "earlier" and could be shown as the earliest copy. This leaks no answer: the person who posted a photo knows when they posted it, and the scored question (is there a confirmed copy older than that?) is untouched. The schema allows `posted_at` only on a negative proxy and only equal to its `scoring.input_date`. The "Dec 6 photo" chip carries the same `posted_at`, for the server route to pass with the link.

Caveats:

- The photographer may have posted the same photo elsewhere first, and Commons mirrors appear quickly. We checked neither.
- The Clipper card is a mass-produced object, so other people's photos of the same card probably exist on Reddit and X. That is deliberate. A pass means the local matcher rejected look-alikes rather than "matching" them.

## What the harness records

For each case the harness passes only `trace_input` (a post URL, image URL or text) to the pipeline and never the expected answer. Every result is parsed with core's `Receipt` zod schema, imported from `@headwater/core` rather than copied. A receipt that fails the schema is recorded as an error, never as "no earlier copy found".

- **Recall (the trace hit rate).** A hit needs all of these:
  - The receipt's headwater row is a `result` that carries a `call_id` and a `raw_response_url`.
  - Its copy is in `copies[]` as a `result` with `match.verified === true` and `match.method` of `perceptual_hash` or `orb_ransac`, the local image matcher's two confirming methods. `none` is a matcher rejection; `text_exact` confirms only a text input.
  - The copy is older than the input and dated no earlier than the known earliest copy.
  - It is no later than the end of the known earliest day plus a tolerance (`--tolerance-days`, default 7), and never more than halfway from the known earliest copy to the input. So a hit is always closer to the origin than to the viral post. For a day-precision target, halfway is measured from the end of that day when the input is on a later day, so a correct copy posted late on the target day (UTC) still hits; when the input is on the target day itself, the deadline is the input time: nothing says when in that day the origin was posted, so any verified copy dated earlier that day is a hit. Halving from 00:00Z would score a correct afternoon origin as a miss.

  An unverified headwater is a miss. Errors and timeouts count as misses.
- **Unchecked copies.** A copy the matcher never answered for (`state: "not_checked"`, `match.method: "not_compared"`: unreadable image, per-candidate limit, verify deadline, cancel) is unscored: never a rejection, never a match. Each case records how many copies were compared, verified and not compared, and a miss says when unchecked copies may hide an earlier one. A positive case whose headwater could not be checked is still a miss, so leaving cases unchecked never raises the hit rate.
- **Review.** A verified copy older than the known earliest is scored `review`. It is listed in the summary and left out of every rate until a human checks it. Once a human confirms it, its URL goes in the case's `scoring.confirmed_older_copies`, and from then on finding it counts as a hit.
- **Live only.** Rates are computed only when every receipt in the run is live: `mode: "live"`, `fixture: false`, no call replayed from a fixture, and at least one live call. A `local` receipt (no subnet call at all, for example a trace cancelled before its first call), a `fixture` or a `mixed` one makes the run a "rehearsal": it computes no rate of any kind (`rates` is null and the report says "TP / FN / FP: not computed (rehearsal)" and prints no latency), its per-case outcome table is a pipeline check only, and `not_live` names the receipts that caused it.
- **Breakdowns.** Recall per category is in the report. Recall per scoring kind is in the JSON only. "Label lost" and "recycled real photo" are the two failure modes the product has to show.
- **Time gap.** Days from the known earliest copy to the copy found (negative means older), and days from the copy found back to the input.
- **Honest negatives.** A `nothing_earlier` case is scored on the receipt's copies, not on whether it has a headwater row:
  - **fail:** a copy the matcher confirmed is dated before the input, or the headwater row names an earlier copy the matcher did not confirm.
  - **inconclusive:** no such copy, but the headwater row is `not_checked`, or a copy dated before the input was left `not_compared`. Inconclusive counts against the pass rate.
  - **pass:** anything else, including a receipt whose only matches are later mirrors of the input. The reason says "only later copies found".
  - For malibu, the known origin is a Facebook post. A confirmed X, Reddit or web copy dated between that post and the input would be a correct find, so it scores `review`.
- **Not covered.** When the known origin is on a platform Headwater does not search, the harness checks that `searched.not_covered` names it.
- **Drift.** The drift row's state and label are stored per case for review. Drift is not scored yet.
- **Not scored.** `origin_unknown` cases (gaza and hollywood), text-input cases (salvador and iran) and any case whose `media.type` is not `image` are run and recorded, but left out of the hit rate. A text input gives the matcher no image to confirm. Core's handling of video posts is unverified until Gate 0, so a video input could measure a missing feature and not the subnets. The rule looks at the input media only: a case whose input is a still but whose known origin is a video (thomas-clark) is still scored, and is an expected miss until Gate 0 shows what a video post returns.
- **Targets that could exist.** An `exact`, `upper_bound` or `event_date` target on X, Reddit or the web must be dated on or after that platform's first day (X 2006-03-21, Reddit 2005-06-23, the web 1991-08-06); the schema rejects an earlier one. This covers `event_date` too: its target is the date of the event, but a hit is a copy dated within the window after it, so an event before the platform existed can never be hit. Use `upper_bound` with the earliest dated copy, or `origin_unknown`. When a target date comes from a Wayback capture the fact check links (kuwait, colorized), the case carries it as `scoring.target_source_url`, and `npm run verify-sources` checks that the fact-check page carries the URL and that its 14-digit capture stamp is `target_date`.
- **The known answer must score as right.** A test builds a verified headwater at each scored case's own covered-origin date and requires `hit` (or `review`, for an `upper_bound` origin dated before its target). A case whose correct answer would score a miss fails the suite.
- **Receipt.** The full receipt is stored per case. Every row carries `{platform, subnet, netuid, call_id, raw_response_url}`, and the raw responses are written under `results/<run_id>/raw/`.
- **Cost per receipt.** Reported cost counts only live calls whose `cost_source` is `x_desearch_cost_usd_header` or `body_cost_usd`: the cost the subnet itself reported. List-price estimates are totalled separately and never added to it. A `fixture` cost (core's `cost.fixture_usd`) is never counted. Live calls with no cost are counted, not estimated.
- **Timeouts.** The case timeout (`--timeout-ms`) reaches core as `signal`, so calls in flight stop and nothing new is sent. Core returns a partial receipt, which is kept (its calls were paid for and count toward cost), but the case is an error. If no receipt arrives 10 s after the timeout, the harness stops waiting and records that too; that backstop is an ordinary timer, so it keeps the process alive even when a stuck trace has nothing else pending. Each case's result is written to disk as soon as it finishes.
- **Latency.** Harness wall-clock time per receipt (p50, p95 and max), plus core's `timings.total_ms` and the p95 of each step, so the 45 s p95 target can be traced to a step.

## Tuning, held-out and error rates

We split the cases in two by a rule nobody controls. We fix the pipeline only while looking at the first half. The second half is run once at the end, every run of it is written down before it starts, and the first run is the number we report, with its error bars.

No number from this set exists yet. A rate appears only after a live run with real keys, and each is defined here first so nobody can pick its meaning after seeing the data.

**Two splits.** Every case is in exactly one of them.

- **Tuning.** The cases we may look at, debug against and tune the pipeline on. `npm run golden` runs only these. The demo chips in `chips.json` come from this split only, and `checkChips` refuses a chip whose case is held out, because a chip is picked by hand for working and says nothing about unseen cases.
- **Held-out.** Cases we do not tune on. They answer one question: does the trace work on cases it was not tuned on.

**The split is a hash, not a choice.** A case is held out when the first byte of `sha256("headwater-split-v1:" + id)` is below 128, and in tuning otherwise. The salt is a constant in `harness/src/split.ts`. A split is never stored on a case. What could still move a case: renaming its id, deleting it, changing the salt, or setting `added_after_first_live_run: true` (which can only move a case into held-out). The pre-registration below closes the first three. Choosing ids to land in a wanted split is possible in principle and is what the pre-registration below makes visible, because every id at that time is on record.

**Pre-registration.** Before the first live run, `npm run preregister` writes `preregistration.json`: the salt, the sha256 of `golden-set.json`, every case id, and the sorted held-out ids with their sha256. It is written once and committed. (Its `golden_set_sha256` is of the set as it stood on December 7. The file changed on December 22, when account names were removed; no case, date, target or split changed.) A held-out run will not start without it. Every run, tuning included, refuses to start if the salt changed or any pre-registered held-out id is gone from the set (removed or renamed); a tuning run with no file present is fine. Once the file exists, an id it lists as held out stays held out even if the salt changes, and a case id it never listed is held out too, so cases added later need no flag. Only an id it lists as a tuning case falls back to the hash. `npm run fingerprint` prints the same values without writing anything. The ledger, not this file, records which run was the first live one (`first_live_run_id`).

**Running held-out cases.** It takes `npm run golden -- --split heldout --heldout-final`; neither flag alone is enough, and `--only` is refused with it: a partial held-out run would use up those cases and could become the counted run. Smoke-test on the tuning split. The harness also refuses if the tree has uncommitted changes outside `results/`, so the commit it records describes the code that ran. Before the first case starts, it appends an entry to `results/heldout-ledger.json`: run id, start time, git commit, sha256 of `golden-set.json`, the case ids, tolerance, timeout, `--only`, and whether the run was live or a rehearsal. A run stopped part-way is still in the ledger, and a rehearsal is logged too, marked as one. The harness never deletes an entry. The ledger file is tracked in git, so a deletion would show in history, and a missing ledger is an error, never recreated. Commit the ledger with every held-out run. Every report says at the top whether it is the counted run (the first live held-out run) or "Repeat #k", and how many held-out runs the ledger holds. Read a repeat as a repeat, not as a second measurement.

**Reviewing, and `npm run rescore -- <run_id>`.** A hit means the matcher verified a copy dated in the window. It does not mean a person looked at it. So a hit counts toward precision only once its URL is in `confirmed_older_copies` or `rejected_copies`, and until every hit is reviewed the report prints "precision: not computed, N hits unreviewed" and lists them. Rescoring re-applies the current review lists to the receipts stored for a run. It makes no subnet call and costs nothing, appends a `rescore` entry to the ledger (a held-out rescore also needs a clean tree, so the review lists are committed), and writes a new report next to the original. The original stays as it was.

**What the outcomes mean.**

| Term | Here it means |
| --- | --- |
| TP | A positive case scored `hit`: a verified earlier copy within tolerance of the known earliest. |
| FN | A positive case scored `miss`, including an error or a timeout. |
| FP, on a negative | A case where the right answer is "no earlier copy found", and the receipt found a confirmed earlier copy, or named an earlier copy the matcher did not confirm (`fail`). |
| TN | The same kind of case, scored `pass`. |
| False match, FP on a positive | The receipt's verified headwater is a URL a person reviewed and put in the case's `scoring.rejected_copies`: not the same image, or not an earlier copy. |
| Inconclusive | A negative that could not be fully checked. Listed separately, and it counts against the negative pass rate. |
| Pending review | A verified copy older than the known earliest (`review`). It is in no rate until a person moves its URL to `confirmed_older_copies` (it becomes a hit) or `rejected_copies` (a false match). The report lists these by URL. |

**What is reported.** Per split, and per category within it:

- **Recall**: TP / (TP + FN + false matches), with the number of unreviewed hits beside it. A wrong match means the true earliest copy was not found, so it counts against recall.
- **Precision on verified headwaters**: TP / (TP + false matches), printed only when every hit is reviewed.
- **Negative pass rate**: TN / (TN + FP + inconclusive + errors).

Each is printed as `k/n = rate (95% CI low to high)`. The interval is the Wilson score interval, a standard range for a proportion that stays sensible at small n and at 0 or n out of n; for example 8 of 10 is 80.0% with an interval of 49.0% to 94.3%. At this set size the intervals are wide, and that width is part of the result. A proportion with n = 0 is printed as "not defined", never 0%. The report also lists every FN, FP, false match, inconclusive and errored negative by case id with its reason. A rehearsal (any receipt replayed or not live) prints none of these rates and no latency, and lists its outcomes as pipeline checks, not failures, as in "Live only" above.

**Not covered by this protocol.** Recall is bounded by what the subnets indexed, so a miss may be a coverage gap and not a trace failure. A fact-checker's earliest copy is not always the true first upload. The held-out split is small, and a share of it is text-input cases and negatives that are not scored as hits, so a rate with n under about 20 says little, whatever its point value.

**Liveness.** A post can carry `liveness: {checked_at_pt, method, status}` with `status` of `live`, `gone` or `unknown` and `method` of `x_oembed`, `reddit_json` or `http_get`. It records whether the origin could still be opened when someone last looked, because a deleted origin may be missing from the subnets for that reason. `npm run dry-run` counts origins on covered platforms by status.

## Running it

```sh
cd core && npm ci && cd ../golden/harness   # the harness imports core as a file dependency
npm ci
npm test                 # schema, chips, publication limits, scoring rules, a fixture rehearsal through real core
npm run dry-run          # validate and print the plan, each case's split and hit deadline; calls nothing
npm run fingerprint      # salt, golden-set hash, sorted held-out ids and their hash
npm run preregister      # write preregistration.json once, before the first live run; commit it
npm run rescore -- <run_id>   # offline: re-apply the current review lists to a stored run
npm run verify-sources   # re-fetch every fact check: quotes still verbatim, cited post IDs still on the page
npm run golden -- [--only id,id] [--tolerance-days 7] [--timeout-ms 120000]   # tuning split only
npm run golden -- --split heldout --heldout-final                              # held-out split, logged first
```

`npm run golden` is the counted run. `src/core-shim.ts` builds it from core's `traceReceipt` with:

- live adapters (`createAdapters({ mode: "live" })`)
- the local matcher from `matcher/`, wrapped with core's `matcherVerifyMatch`, which hands it image bytes only (12 s limit, the same as core's per-candidate limit)
- an `FsRawStore`
- core's `httpFetchImage`, which downloads the input and every candidate through core's address guard; an image it cannot download is recorded as not compared
- the case timeout as `signal`

It stops before the first case if a key (`DESEARCH_API_KEY`, `MACROCOSMOS_API_KEY`, `CHUTES_API_KEY`) or the matcher is missing. It never falls back to a fixture or stand-in matcher.

## Public copy

**No private account is named in this folder.** Most posts here belong to private individuals whom a fact check cited, so each is kept by its post ID, as `x.com/i/status/<id>`, which opens the same post without its author's handle. Where a link could not drop a name (one Facebook page, two archive captures) the link was removed, and quotes are cut to stop short of one. Only public offices and officials are named. A test holds the whole set, this README and the chip copy to that (`accountsNamed` in `harness/src/load.ts`). Two cases, super-bowl and gaza, carry a `visual_limit`: their pictures are never used as artwork. A live receipt may show a handle that a subnet returned, because that is the product.

**Chip links are server-only.** A chip's `link` is the post the app traces, by ID. The web app never renders it and never puts it in page HTML, the chip list or the receipt's input line: the client sends the chip `id`, and the server route looks up `link` in `chips.json` and traces it. The page and the chip list never show a chip's link, and no receipt row shows an X post's link unless a subnet returned that post; the input line shows `display_label`. (For the Commons photo chip, the traced-image row is the image link itself, which names no account.) The link is sent to Desearch (SN22) and Data Universe (SN13) to read the post, so it appears in the receipt's input field, its call records and those raw calls, and a subnet's answer may show who posted it. That is the product, and it is why only confirmed chips run. Where the input is shown (the chip, the input field after a chip is picked, the receipt's input line before the viral-post row comes back), the app shows `display_label`, which is platform and month only ("X post, Oct 2024"). `checkChips` refuses any other display label, and any link that names an account.

## Caveats

- Recall is limited to what the subnets have indexed. A miss can mean the subnet never held the post, not that the trace logic failed. Gate 0's depth measurement should be read next to every run.
- Headwater does not search Facebook, Instagram, TikTok or Telegram (or Threads, YouTube and Truth Social, which some cases touch). A first copy on those platforms is reported as not found.
- Deleted posts (`url_status: "cited_deleted"`) and archive-only links may fail to ingest. Two cases (salvador-prison-cecot-2025, iran-retribution-photo-2026) use text input because no live public post with the image is cited.
- Fact checks establish the earliest copy they found, not necessarily the true first upload. Several scoring targets are upper bounds for that reason.
- Text-input cases should switch to an image input once a public copy is confirmed; until then they are recorded, not scored.
- The set is 32 fact-checked cases and 8 negative proxies. The plan's ~60-artifact set, including our own transformed copies (crops, borders, screenshots), is still to build.
- TODO: add a fixed-camera case. We need a fact-checked image where frames from the same fixed camera (a webcam, a traffic or weather camera, a CCTV still), taken hours or days apart, are the point of the check. The keypoint matcher may confirm two different frames from the same camera as the same image, because the static background dominates. No such case is in the set yet, so this failure mode is not measured. Searches of Snopes, Lead Stories, Full Fact, AAP, PolitiFact, EBU and others (webcam, traffic camera, CCTV, volcano and weather camera, 2022-2026) found only a Facebook-origin FAA weather-camera case (Lead Stories, July 2024), which is on a platform we do not search.
