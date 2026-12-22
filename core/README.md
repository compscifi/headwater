# @headwater/core

The trace pipeline behind a Headwater receipt. It has three parts:

- **Typed adapters** for three Bittensor subnet APIs, plus a fourth that is off by default:
  - Desearch (SN22)
  - Data Universe (SN13)
  - Chutes (SN64)
  - It's AI (SN32), off by default
- **Deterministic local checks:**
  - quote verification
  - date windows
  - earliest-copy selection
- **A small orchestrator.** It streams events and returns a receipt that validates against a zod schema.

It runs on Node 24 with no native dependencies and no framework. It is meant to be imported server-side by the Next.js app and by the golden-set harness.

API shapes, prices and limits come from each provider's public docs, read on December 6, 2026. The header of each file in `src/adapters/` gives the source.

## Run

```bash
cd core
npm ci
npm test                 # vitest, fixture mode, no network
npm run typecheck

# Fixture replay (no keys, no network):
npm run -s trace -- --mode fixture --scenario recycled-photo \
  --input https://x.com/example_viral/status/1991000000000000001
npm run -s trace -- --mode fixture --scenario fresh-photo --input ./some.jpg \
  --caption "Morning fog over the reservoir trail, taken on my walk today"

# Live (real subnet calls; needs keys in the environment):
npm run -s trace -- --mode live --input https://x.com/<user>/status/<id> --events --matcher ../matcher/dist/index.js
```

**`--input` forms.** It accepts:
- an X or Reddit post link
- an image URL
- a local image file
- `text:<words>`

**Other flags:**
- `--events` writes the event stream to stderr as NDJSON.
- `--its-ai` turns on the It's AI adapter.
- `--matcher <module>` loads the matcher package (or any module exporting its `verifyMatch`). It gets image bytes only, so it compares candidates in live mode, where core downloads them; in fixture mode every candidate stays `not_checked`. Without it, live mode cannot compare any candidate, so every copy is `not_checked` and the headwater says "N earlier candidates were not compared: image matcher unavailable".

### Scenarios

The fixture scenarios live in `fixtures/<adapter>/<scenario>.<endpoint>.json`:

| Scenario | What it replays |
| --- | --- |
| `recycled-photo` | Headwater found, drift labelled, one invented quote rejected |
| `fresh-photo` | Nothing found upstream |
| `chutes-down` | Chutes times out |
| `desearch-down` | Desearch returns 503 |
| `demo-eiffel` | The deployed demo: a 1902 photo posted as tonight's news; headwater found, drift labelled. Pair with `fixtureFetchImage()` and the real matcher: the media URLs map to public-domain photos in `fixtures/demo-images/`; three of the matched re-uploads are copies we derived from one real scan (a crop, a blurred resize, a bordered frame; `scripts/derive-demo-images.mjs`) |
| `demo-fresh` | The deployed demo's honest negative: nothing found upstream |

**Every fixture except two is hand-written** from the documented shapes and says so in `_fixture_source` ("hand-written from <doc url>, not a recorded response"). The exceptions are `fixtures/chutes/recorded-2026-12-06.models.json`, a real response from the keyless Chutes model list, and `fixtures/desearch/recorded-2026-12-21.web-index.json`, a real `POST /search` answer. Only tests read them. Call records keep that label in `fixture_source`, and a fixture call is `mode: "fixture"`, never `live`. Replace a fixture with a real recording only from a live call, and label it as recorded.

## Environment

Copy the names from `.env.example`. Values live outside the repo.

| Variable | Used for |
| --- | --- |
| `DESEARCH_API_KEY` | Desearch, sent as `Authorization: <key>` |
| `MACROCOSMOS_API_KEY` | Data Universe via Constellation, sent as `Authorization: Bearer <key>` |
| `CHUTES_API_KEY` | Chutes, sent as `Authorization: Bearer <key>` |
| `ITSAI_API_KEY` | It's AI, sent as `Authorization: APIKey <key>`. Only read when `ITSAI_ENABLED=1` or `--its-ai` is set |

Live mode checks all required names up front and fails with one message that lists every missing variable.

## Using it from code

```ts
import { traceReceipt, createAdapters, FsRawStore, type TraceEvent } from "@headwater/core";

const receipt = await traceReceipt(
  { kind: "x_url", url },
  {
    adapters: createAdapters({ mode: "live" }),     // keys from process.env
    verifyMatch,                                     // from the matcher package
    rawStore: new FsRawStore({ dir: "/tmp/raw", urlFor: (r, c) => `/api/raw/${r}/${c}` }),
    // fetchImage defaults to httpFetchImage when any adapter is live; pass null to keep images as URLs
    onEvent: (e: TraceEvent) => sse.send(e),
    signal: request.signal,                          // optional; cancels the trace when the client goes away
  },
);
```

**Cancelling.** `signal` aborts every step: calls in flight stop, nothing new is sent, and the receipt still comes back with unfinished rows `not_checked` ("... call was not sent: the trace was cancelled by the caller") and a note.

**Inputs** (`TraceInput`):
- `x_url`
- `reddit_url`
- `image_upload` (`bytes`, `mime`, optional `caption` and `posted_at`)
- `image_url`
- `text`

**The matcher contract.** Core does not import the matcher package; it wraps it:

```ts
import * as matcher from "@headwater/matcher";
const verifyMatch = matcherVerifyMatch(matcher);   // hands the matcher image bytes only, never a URL

type VerifyMatch = (viral: ImageRef, candidate: ImageRef, signal: AbortSignal) => Promise<MatcherAnswer>;
// MatcherAnswer = matcher/src/verify.ts MatchEvidence:
//   { method: "perceptual_hash" | "orb_ransac" | "none", phash_distance, dhash_distance,
//     inliers, inlier_ratio, verified, reason }
```

**Images reach the matcher as bytes only.** Candidate media URLs come from subnet responses (Data Universe records are supplied by miners), so core downloads the viral image and every candidate itself, through `fetchImage` under the per-candidate limit, and hands the matcher bytes. `fetchImage` defaults to the guarded `httpFetchImage` (see "Image downloads") whenever any adapter is live, so going live stays a config change. `matcherVerifyMatch` throws `ImageInputError` for an `ImageRef` that has only a URL, so the matcher never fetches on core's behalf; a refused or failed download becomes a `not_checked` copy ("the image could not be loaded (refusing to fetch a private address ...)"). Fixture runs have no downloader and pass URLs, which only the fixture matcher reads.

Every answer is validated (`MatcherEvidence` in `src/schema.ts`): `verified` must be true exactly when `method` is `perceptual_hash` or `orb_ransac`. An answer that fails validation is treated as "could not check".

Each photo is compared under `limits.verifyTimeoutMs` (12 s: the download plus ORB) and the verify step deadline. **A throw is never "not a copy".** The matcher's `ImageInputError` (unreadable or refused image), `MatcherUnavailableError` (no matcher connected), the per-candidate limit, the step deadline and a cancel all record the candidate as a `not_checked` copy with `match.method: "not_compared"` and the reason. Only `verified: false` from the matcher is a rejection.

### Confirmed match

A copy is confirmed if and only if the matcher says `verified: true`. **Hashes are only a prefilter: every verified match is confirmed by a local pixel or keypoint check**, never by a hash distance alone and never by a model. The matcher (version in `MATCH_CONFIG.version`, now `matcher/v4`) says `verified: true` only when the pair passes in both directions (each image taken as the viral one), each direction by one of these routes:
- **near duplicate** (method `perceptual_hash`): pHash ≤ 10 and dHash ≤ 10 (out of 64) nominate the pair, and then a fine pixel check must pass: both images at the same pixel density, the candidate aligned onto the viral image, 16 px cells compared by normalised cross-correlation with text and UI included, no group of more than 2 adjacent cells disagreeing and at most 3% of cells disagreeing. A hash hit that fails the pixel check falls through to the keypoint rules;
- **keypoint match** (method `orb_ransac`): ORB keypoints and a RANSAC homography under a fixed seed that passes the geometry checks (≥ 25 inliers, inlier ratio ≥ 0.4, inliers spread over ≥ 5% of both images, sane scale, shear and perspective), and the photometric check (aligned pixels agree in ≥ 55% of at least 6 textured cells); or
- **low-texture keypoint match** (method `orb_ransac`, for smoke, sky and night shots): ≥ 50 inliers, ratio ≥ 0.8, a sane homography, and the fine pixel check over the overlap.

The receipt row shows which method confirmed each copy (`match.method`, with the distances, inliers and the matcher's `reason`). The thresholds and the measurements behind them live in `matcher/src/config.ts` and the matcher README. For a text input, the only confirming method is `text_exact`: the viral text appears verbatim in the candidate. `selectEarliestVerified` accepts only `perceptual_hash`, `orb_ransac` and `text_exact`, whatever the `verified` flag says, and the schema rejects a copy that claims `verified` with any other method. No model output can confirm a copy.

## The receipt

The schema lives in `src/schema.ts` (`Receipt`, version `headwater.receipt.v1`).

**Provenance on every row.** Every row carries `{platform, subnet, netuid, call_id, raw_response_url, related_call_ids, state, reason}`. The rows are:
- `viral_post`
- `describe`
- each of `copies[]`
- `headwater`
- `drift`
- `text_check`
- `amplifiers`

**Row states:**
- `result`: the row must have a `call_id` and a `raw_response_url`. The schema rejects a result row without them.
- `none_found`, `not_checked`, `not_applicable`: the row must carry a human `reason`.

**Local work** (hashing an upload, reading pasted text) gets a `subnet: "local"`, `mode: "local"` call record. Its row still links a raw document, which holds the hash, never the image.

**`copies[]`** holds every earlier candidate handed to the matcher, ordered by time: compared ones (confirmed or rejected) as `result`, ones that got no verdict as `not_checked` with the reason. A post found by several calls (for example by SN22 and SN13) is one copy whose `related_call_ids` list the other calls.

**`headwater`** is the earliest confirmed copy (see "Confirmed match"). Ties are broken by platform (X, Reddit, web), then by URL. When there is none:
- `none_found`, "No earlier copy found in the searched window (start to end).", **only** when every window had at least one source answer and every comparable candidate got a verdict. Platforms missing from some windows are named ("Reddit was not searched in the 365-day window."), and so are earlier posts that had nothing to compare ("2 earlier posts had no image and could not be compared.").
- otherwise `not_checked`, with exactly what was missing, e.g. "6 earlier candidates were not compared: image matcher unavailable", "6 earlier candidates were not compared: verify deadline reached after 0 of 6", "The 365-day window failed on every source", "The trace was cancelled before it finished".

When a headwater is named but earlier candidates were not compared, or a window failed, a note says an earlier copy may exist.

**`drift.quotes[]`** keeps every quote the model gave, each with a `verified` flag from the local check in `src/quoteCheck.ts`:
- normalization: NFC, curly quotes made straight, whitespace collapsed; nothing fuzzier
- minimum length: 4 characters

The UI must show only verified quotes. If none verify, the drift label is withheld.

**`searched`** lists:
- every source with its counts of calls sent, failed and `not_sent` (planned but never sent: deadline, cancel or budget), and the reason a source failed
- the date windows
- the queries
- the candidate counts: found, earlier than the viral post, comparable, compared, not compared, verified
- the platforms not covered: Facebook, Instagram, TikTok and Telegram

**`calls[]`** holds a `CallRecord` per request actually sent: endpoint, redacted request, HTTP status, outcome, attempts, timing, cost, mode, raw link. A call that would have started after its deadline is not sent and has no record; its row is `not_checked` instead. A call cut mid-flight by a step deadline says "stopped after N ms: the trace step deadline (45000 ms) passed", not that the server was slow.

**Cost and mode never mix fixture data with spend:**
- `cost.reported_usd`: live calls, from `X-Desearch-Cost-Usd` (or a body `cost_usd`).
- `cost.estimated_usd`: live calls, list-price estimates (`estimate_from_list_price`): Data Universe records × $0.15/1K (per returned record; the worst case is the full `limit`), Chutes token usage × model price.
- `cost.fixture_usd`: the same arithmetic on replayed fixtures (`cost_source: "fixture"`). Never spend.
- `mode` comes from the subnet calls made: `live`, `fixture`, `mixed`, or `local` when no subnet call was made. Never `live` by default.
- `fixture: true` and `fixture_kinds` (`hand_written`, `recorded`) tell the UI to badge a receipt that contains replayed data; each call carries `fixture_kind`.

**`timings`** has per-step durations for p50/p95 measurement.

## Pipeline

```
Ingest ─► Describe (Chutes) ─► Trace: Desearch pool (6 at once): X 1d ×3, dated web index ×1, web ×2, X 7d…365d ×3 each,
                                             then one read by link of posts that came back without their photos
                                       ∥ Data Universe pool (4 at once): X and Reddit × 2 spans (30 days, then back to 365)
                               ∥ Amplifiers: one Desearch X search over [post, post + 3 days]
                                             → Desearch user posts for the top 3 accounts
                             ─► Verify (matcher, every photo of a post, max 40 posts, 4 at once, 12 s a photo)
                             ─► Drift (Chutes, quotes checked locally) ∥ Text check (It's AI, if on)
                             ─► Compose + schema validation
```

**Code layout.** `src/trace.ts` is the orchestrator. Each step lives in `src/steps/`: `ingest`, `describe`, `search` (task building, per-subnet pools, window stats, candidate merge), `amplifiers`, `verify`, `drift`, `textCheck` and `compose` (headwater, cost, receipt). `run.ts` holds the per-receipt state they share (events, call log, notes, budget, step deadlines); `types.ts` holds the public option types.

**Windows.** They step backward from the viral post's time: 1, 7, 30, 180 and 365 days. They do not overlap, and both ends are inclusive to the second.

**Queries** (`src/queries.ts`). X search needs every word of a plain query, and the first poster often used other words than the viral caption. So each X window gets three searches: Chutes' lead query as written, then broader ones built from the term most of its queries share: that term alone when it is a name of several words, and that term with any of three others (`Trump (Gandhi OR Jesus OR Kennedy)`). `searched.queries_sent` lists them all.

**Data Universe asks for less, over more.** Its miners send nothing when a search matches nothing (`scrape_on_demand_job` in the subnet's `neurons/miner.py` skips empty results), so a narrow search does not return empty: it hangs until it times out. Each platform therefore gets two calls over wide spans, with one name or two words. Answers come newest first, so when one is full, the windows older than its oldest post are not counted as searched.

**Photos.** Desearch's image filter finds posts with photos, but some miners leave the photo out of the answer. Those posts (up to 40) are read again by link in one `GET /twitter/urls` call. Every photo of a post is compared, up to four; the copy's `media_url` is the one that matched, or the closest. If one photo could not be compared and none matched, the post is `not_checked`.

**Choosing what to compare.** With more than 40 comparable candidates, each window gets its share in turn, highest search rank first. The rest count as not compared, and when one of them is earlier than the headwater a note says an earlier copy may exist.

**Web leads.** `GET /web` returns pages with no dates. `POST /search` takes a publication-date window, so one call per receipt asks for the lead query from the oldest window's first day to the day before the viral post (the index dates by day only, so the post's own day is left out). `web_leads[].published_date` is the index's date, kept only when it falls inside that window. No web result carries an image, so none is ever a copy. Checked live once on Dec 21, 2026: HTTP 200 in 2.2 s, 6 pages, every one dated, `cost_usd: 0.003` in the body and no cost header. `fixtures/desearch/recorded-2026-12-21.web-index.json` is that answer with each highlight shortened.

**Call budget per receipt** (`src/budget.ts`, all configurable):

| Calls | Cap |
| --- | --- |
| Desearch X search | 16 |
| Desearch web (`GET /web`, no dates) | 2 |
| Desearch web index (`POST /search`, dated) | 1 |
| Desearch posts by link (ingest, missing photos) | 2 |
| Desearch user posts | 3 |
| Desearch Reddit post | 1 |
| Data Universe | 5 |
| Chutes | 2 |
| It's AI | 2 |

**Amplifiers.** Only accounts posting matching text from the viral post's time through three days after it (or until now, if sooner) count; anyone earlier is a candidate for the origin, not an amplifier. The search adds `is_image` when there is an image, but the accounts' images are **not** compared: the row carries `images_verified: false` and its `window`, and the UI must label it "accounts posting matching text (images not verified)". A post under an hour old, or one whose time is unknown (an upload with no `posted_at`), gives `not_applicable`. Amplifiers do not wait for any trace window.

**Timeouts.** Each call has a timeout: Desearch 20 s, Data Universe 40 s, Chutes and It's AI 30 s, each verify 12 s. Each step also has a deadline (`DEFAULT_STEP_TIMEOUTS_MS`) that aborts any call still running; calls not yet started at the deadline are never sent.

### Timing budget against the 45 s p95 target

Two live traces measured on Dec 22, 2026 (X links, so not a p95), with images downloaded:

| Step | Trace 1 | Trace 2 |
| --- | --- | --- |
| Ingest | 0.8 s | 0.7 s |
| Describe | 8.8 s | 8.2 s |
| Search | 40.0 s | 40.0 s |
| Verify (40 posts) | 14.5 s | 14.1 s |
| Drift | 2.0 s | 1.8 s |
| **Total** | **66.2 s** | **64.8 s** |

Desearch finished in about 18 s in both. Data Universe answered all four X calls (2.3, 2.3, 34.1 and 36.6 s) and none of the four Reddit calls, which hit the 40 s timeout and set the length of the search step. No Reddit call over `r/all` has ever answered. The web app gives a live search 45 s and the whole trace 110 s (`web/src/server/trace-producer.ts`), inside a 120 s function.

| Step | Work on the critical path | Expected | Deadline |
| --- | --- | --- | --- |
| Ingest | Desearch `/twitter/urls` (DU URL mode only if Desearch fails, about 30 s) | about 2 s | 25 s |
| Describe | one Chutes vision call | 3 to 10 s | 35 s |
| Trace ∥ Amplifiers | DU: 4 calls at once, 2 to 37 s each, or the 40 s timeout for a miss. Desearch: 18 calls, 6 at a time, 2 to 10 s each (about 18 s), then the photo read. Amplifiers: 1 search + 3 samples, about 11 s, in parallel | up to 40 s (DU) | 45 s / 30 s |
| Verify | up to 40 candidates, 4 at a time, up to four photos each (download + ORB) | about 15 s | 40 s, 12 s a photo |
| Drift ∥ Text check | one Chutes text call | about 3 s | 30 s / 35 s |

That is **over the 45 s p95 target**, and waiting for Data Universe is most of it. Options, to be chosen on measured numbers: verify Desearch candidates while DU is still running, or drop the Reddit calls until `r/all` answers. Worst case with every deadline hit is the sum of the deadlines (about 3.5 minutes), which only happens when subnets hang; the receipt then says which rows were cut.

**Transport.** Data Universe's load balancer refuses HTTP/1.1 (HTTP 464), which is all Node's `fetch` speaks, so its live https calls go through `src/adapters/http2Fetch.ts` (`node:http2`, one session per call, closed when the call ends). An injected `fetchImpl` still wins. Stubbing the global `fetch` does not catch these calls.

**Retries:**
- A 429 is retried with backoff: `Retry-After`, then `rate_limit.retry_after_seconds`, then 500 ms × 2ⁿ capped at 8 s. At most 3 retries.
- It's AI's `400 validation:rate_limit` counts as a 429.
- A 402 is never retried. Neither is It's AI's `403 rich_limit:words_limit_reached`.

**Fallbacks:**
- **Chutes down:** queries are built from caption keywords and drift is skipped. The receipt notes both.
- **Desearch down:** Data Universe drives the trace alone, and the receipt says so. For an X link, Data Universe's URL mode reads the post.
- **No source answers:** the headwater is `not_checked`, never `none_found`.

## Events

`onEvent` receives a `TraceEvent` (`src/events.ts`). The web app can forward each one as an SSE message.

| `type` | Payload |
| --- | --- |
| `receipt_started` | `receipt_id`, `input`. Always the first event |
| `row_started` | `row`, `label` |
| `row_result` | `row`, `state`, `reason`, `call_ids`, `data` (the finished row object when there is one) |
| `call_recorded` | `call` (a `CallRecord`) |
| `note` | `text`: an honest fallback message, also kept in `receipt.notes` |
| `done` | `receipt` |

**Row ids** are stable within a run:
- `viral_post`, `describe`, `headwater`, `drift`, `text_check`, `amplifiers`
- `trace.desearch_x.<window>.<query>`, `trace.du_x.<window>`, `trace.du_reddit.<window>`, `trace.desearch_web.<n>`, `trace.desearch_index.<n>`. A planned call that was never sent still gets its row, `not_checked` with an empty `call_ids` and the reason
- `copy.<copy_id>`

## Raw responses

**What is stored.** Every subnet call, live or fixture, and including failures, is written through a `RawStore` (`src/rawStore.ts`) as a `RawDocument`. It holds the redacted request and the response status, headers and body as received. Its URL becomes the row's `raw_response_url`.

**Stores:**
- `FsRawStore` writes `<dir>/<receipt_id>/<call_id>.json`. The CLI uses `core/.raw/`, which is gitignored.
- `MemoryRawStore` is for tests.
- A blob store for Vercel implements the same `put` and `get`.

**Redaction** (`src/redact.ts`, tested in `test/adapter.test.ts`):
- Requests (built by us): credential headers (Authorization, API-key headers, cookies, Bittensor signatures), credential query parameters (`key`, `api_key`, `token` and similar) and body fields with those exact names become `[REDACTED]`. The match is exact on purpose, so `keywords` survives. Inline base64 images become their byte count and SHA-256.
- Responses are kept **as received**, except that our API key is removed wherever it appears, in its literal, URL-encoded (either case), form-encoded, base64 and base64url forms, in values and object keys. A response field merely named `token` is kept. `set-cookie` is redacted.
- Every change is listed in the raw document's `redactions: [{path, reason}]` (e.g. `{path: "response.body.detail", reason: "contained the API key"}`), so the viewer can mark it.
- Error text (call records, thrown `AdapterCallError` messages, SSE events) is built from the scrubbed response, and scrubbed before it is truncated, so a key cannot leak through an error or as a prefix cut at 300 characters.

**Image downloads** (`src/fetchImage.ts`, `src/address.ts`, tested in `test/fetchImage.test.ts` against a loopback server):
- `httpFetchImage` accepts only `http:` and `https:`. It strips trailing dots (`localhost.`) and refuses `localhost`, `*.localhost`, `*.local` and `*.internal` by name.
- Each hop resolves its host once and refuses it if the literal or any resolved address is not public unicast: private, loopback, link-local, CGNAT (100.64/10), 0/8, benchmarking (198.18/15), documentation, multicast and 240/4 for IPv4; for IPv6 only global unicast 2000::/3 is allowed, so `::`, `::1`, IPv4-mapped (`::ffff:127.0.0.1`), NAT64 (`64:ff9b::/96`), ULA, link-local, multicast, Teredo, 6to4 and documentation are refused.
- The socket connects to the exact address that was checked (a pinned `lookup` on a `node:http`/`node:https` request), so a second DNS answer cannot swap in a private one (DNS rebinding). The TLS name is still the host name.
- Redirects are followed by hand, at most 3, and every hop is checked and pinned the same way.
- One 15 s timeout covers every hop and the body. The body must be `image/*` and is read in chunks, stopping at 8 MB even without a `content-length`.
