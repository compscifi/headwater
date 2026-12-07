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

API shapes, prices and limits come from `research/gate0-2026-12-06.md`.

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
- `--matcher <module>` loads a module that exports `verifyMatch`. Without it, live mode cannot verify any image match, so it names no headwater and says so on every copy.

### Scenarios

The fixture scenarios live in `fixtures/<adapter>/<scenario>.<endpoint>.json`:

| Scenario | What it replays |
| --- | --- |
| `recycled-photo` | Headwater found, drift labelled, one invented quote rejected |
| `fresh-photo` | Nothing found upstream |
| `chutes-down` | Chutes times out |
| `desearch-down` | Desearch returns 503 |

**Every fixture except one is hand-written** from the documented shapes and says so in `_fixture_source` ("hand-written from <doc url>, not a recorded response"). The exception is `fixtures/chutes/recorded-2026-12-06.models.json`, a real response from the keyless Chutes model list. Call records keep that label in `fixture_source`, and a fixture call is `mode: "fixture"`, never `live`. Replace a fixture with a real recording only from a live call, and label it as recorded.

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
    fetchImage: httpFetchImage,                      // optional; without it, image URLs are passed on
    onEvent: (e: TraceEvent) => sse.send(e),
  },
);
```

**Inputs** (`TraceInput`):
- `x_url`
- `reddit_url`
- `image_upload` (`bytes`, `mime`, optional `caption` and `posted_at`)
- `image_url`
- `text`

**The matcher contract:**

```ts
type VerifyMatch = (viral: ImageRef, candidate: ImageRef, signal?: AbortSignal) => Promise<MatchEvidence>;
// ImageRef      = { url?: string; bytes?: Uint8Array; mime?: string; sha256?: string }
// MatchEvidence = { method: "exact_bytes" | "phash" | "keypoint_ransac" | "text_exact" | "unavailable",
//                   phash_distance: number | null, inliers: number | null, inlier_ratio: number | null,
//                   verified: boolean, detail: string | null }
```

The candidate usually arrives as a URL only. The matcher fetches it, or the caller wraps `verifyMatch` with a fetcher. When `verifyMatch` throws, that copy is recorded as `method: "unavailable", verified: false` with the reason.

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

**`copies[]`** holds every earlier candidate that was compared, with its match evidence, ordered by time. **`headwater`** is the earliest copy with `match.verified === true`. Ties are broken by platform (X, Reddit, web), then by URL.

**`drift.quotes[]`** keeps every quote the model gave, each with a `verified` flag from the local check in `src/quoteCheck.ts`:
- normalization: NFC, curly quotes made straight, whitespace collapsed; nothing fuzzier
- minimum length: 4 characters

The UI must show only verified quotes. If none verify, the drift label is withheld.

**`searched`** lists:
- every source with its call and failure counts, and the reason a source failed
- the date windows
- the queries
- the candidate counts
- the platforms not covered: Facebook, Instagram, TikTok and Telegram

**`calls[]`** holds a `CallRecord` per call: endpoint, redacted request, HTTP status, outcome, attempts, timing, cost, mode, raw link. Cost comes from `X-Desearch-Cost-Usd` when Desearch sends it. Otherwise it is an estimate from list prices, labelled `estimate_from_list_price`: Data Universe records × $0.15/1K, and Chutes token usage × model price.

**`timings`** has per-step durations for p50/p95 measurement.

## Pipeline

```
Ingest ─► Describe (Chutes) ─► Trace: Desearch X ×(2 queries × 5 windows) ∥ Desearch web ×2
                                       ∥ Data Universe X and Reddit × 5 windows
                               ∥ Amplifiers: window 1d + one search up to 3 days after the post
                                             → Desearch user posts for the top 3 accounts
                             ─► Verify (injected verifyMatch, earliest first, max 30)
                             ─► Drift (Chutes, quotes checked locally) ∥ Text check (It's AI, if on)
                             ─► Compose + schema validation
```

**Windows.** They step backward from the viral post's time: 1, 7, 30, 180 and 365 days. They do not overlap, and both ends are inclusive to the second.

**Call budget per receipt** (`src/budget.ts`, all configurable):

| Calls | Cap |
| --- | --- |
| Desearch X search | 11 |
| Desearch web | 2 |
| Desearch ingest | 1 |
| Desearch user posts | 3 |
| Desearch Reddit post | 1 |
| Data Universe | 11 |
| Chutes | 2 |
| It's AI | 2 |

**Timeouts.** Each call has a timeout: Desearch 20 s, Data Universe 40 s, Chutes and It's AI 30 s. Each step also has a deadline (`DEFAULT_STEP_TIMEOUTS_MS`) that aborts any call still running.

**Retries:**
- A 429 is retried with backoff: `Retry-After`, then `rate_limit.retry_after_seconds`, then 500 ms × 2ⁿ capped at 8 s. At most 3 retries.
- It's AI's `400 validation:rate_limit` counts as a 429.
- A 402 is never retried. Neither is It's AI's `403 rich_limit:words_limit_reached`.

**Fallbacks.** These follow section 6 of the proposal:
- **Chutes down:** queries are built from caption keywords and drift is skipped. The receipt notes both.
- **Desearch down:** Data Universe drives the trace alone, and the receipt says so. For an X link, Data Universe's URL mode reads the post.
- **No source answers:** the headwater is `not_checked`, never `none_found`.

## Events

`onEvent` receives a `TraceEvent` (`src/events.ts`). The web app can forward each one as an SSE message.

| `type` | Payload |
| --- | --- |
| `receipt_started` | `receipt_id`, `input` |
| `row_started` | `row`, `label` |
| `row_result` | `row`, `state`, `reason`, `call_ids`, `data` (the finished row object when there is one) |
| `call_recorded` | `call` (a `CallRecord`) |
| `note` | `text`: an honest fallback message, also kept in `receipt.notes` |
| `done` | `receipt` |

**Row ids** are stable within a run:
- `viral_post`, `describe`, `headwater`, `drift`, `text_check`, `amplifiers`
- `trace.desearch_x.<window>.<query>`, `trace.du_x.<window>`, `trace.du_reddit.<window>`, `trace.desearch_web.<n>`
- `copy.<copy_id>`

## Raw responses

**What is stored.** Every subnet call, live or fixture, and including failures, is written through a `RawStore` (`src/rawStore.ts`) as a `RawDocument`. It holds the redacted request and the response status, headers and body as received. Its URL becomes the row's `raw_response_url`.

**Stores:**
- `FsRawStore` writes `<dir>/<receipt_id>/<call_id>.json`. The CLI uses `core/.raw/`, which is gitignored.
- `MemoryRawStore` is for tests.
- A blob store for Vercel implements the same `put` and `get`.

**Redaction** (`src/redact.ts`, tested in `test/adapter.test.ts`):
- Secret headers become `[REDACTED]`: Authorization, API-key headers, cookies, Bittensor signatures.
- URL query parameters named `key`, `api_key`, `token` and similar become `[REDACTED]`.
- Body fields with those exact names become `[REDACTED]` in requests and responses. The match is exact on purpose, so `keywords` survives.
- Inline base64 images are replaced by their byte count and SHA-256.
- Finally, the configured key is scrubbed from the serialized document wherever it appears.

**Image downloads.** `httpFetchImage` refuses non-HTTP URLs, literal private or loopback hosts, and redirects. It does not resolve DNS, so a public deployment still needs an egress rule against private ranges.
