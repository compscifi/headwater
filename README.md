<p align="center"><img src="docs/headwater-banner.png" alt="Contour lines around a single thin stream rising from a river to its source" width="100%"></p>

# Headwater

*Trace anything upstream.*

Headwater gives a viral post or image an origin receipt. It shows the earliest copy it can find on X, Reddit and the web, what the first poster said it was, how the caption changed on the way down, and who is amplifying it. Every line of the receipt links to the raw response of the Bittensor subnet call that produced it. Earlier copies are confirmed by local image matching, not by a model's guess. It is a receipt, not a truth verdict.

Built for the 2026 Bittensor Global Hackathon, Track 3 (Build with Bittensor Subnets).

![A finished receipt at 1440 px: the earliest confirmed copy, nine months before the traced post, with its subnet tag and raw-call link](web/docs/screenshots/receipt-eiffel-1440x900.png)

## How a trace works

```
input (post link, image link or file)
  └─ Describe     Chutes, SN64: a vision-language model reads the image and writes search queries (strict JSON)
       ├─ Trace        Desearch, SN22 (X and web search) + Data Universe, SN13 (X and Reddit posts)
       └─ Amplifiers   Desearch, SN22: who is pushing it now
            └─ Verify  local: perceptual-hash prefilter, ORB keypoints + RANSAC (fixed seed and thresholds),
                       exact-substring quote check, date ordering
                 └─ Drift   Chutes, SN64: how the caption changed between confirmed copies
                      └─ receipt (schema headwater.receipt.v1), streamed to the page as it fills
```

- **Models propose, local code verifies.** A candidate counts as a copy only when the matcher confirms it is the same image. Quotes count only when they appear word for word, and order comes from post dates.
- **Every row carries its source.** Each row has `{platform, subnet, netuid, call_id, raw_response_url}`. The raw response is stored with keys removed and opens from the row.
- **Honest negatives.** When nothing earlier turns up, the receipt says "no earlier copy found in the searched window" and lists every search it ran. Facebook, Instagram, TikTok and Telegram are not covered.
- **It's AI (SN32)** adds a "reads as machine-written" check on text. It is built and off by default.

## Repository

| Path | What it is |
| --- | --- |
| [`web/`](web/README.md) | Next.js 16 site and server routes: `POST /api/trace` (event stream), `GET /api/raw/[receiptId]/[callId]`, `GET /api/health`. Deploys to Vercel with no custom server. |
| [`core/`](core/README.md) | The pipeline: typed subnet adapters (fixture and live modes), the step graph, redaction, SSRF-safe image fetch, and the receipt schema. |
| [`matcher/`](matcher/README.md) | Local image matching (pHash/dHash prefilter, pixel check, ORB + RANSAC) in a worker pool with a hard deadline. |
| [`golden/`](golden/README.md) | Fact-checked cases with known origins, fresh negatives, and a harness that scores only matcher-verified hits, with a pre-registered held-out split. |
| `reel/` | Source for the 9:16 explainer reel (HTML `render(t)` plus a puppeteer and ffmpeg render). |
| `design/`, `taste/` | Design plan, proofs and visual references. |

## Run it from a clean clone

Requires Node 24, plus `npm`.

```sh
git clone <this repo> headwater && cd headwater

# Site (also installs core and matcher, the same install Vercel runs)
cd web
sh -ec "$(node -p 'require("./vercel.json").installCommand')"
npm run dev                  # http://localhost:3000

# Tests, per package
cd ../core    && npm ci && npm test
cd ../matcher && npm ci && npm run test:unit
cd ../golden/harness && npm ci && npm test
```

Keys are optional and server-only. Copy `web/.env.example` to `web/.env.local` and fill in what you have:

| Variable | Subnet |
| --- | --- |
| `DESEARCH_API_KEY` | Desearch, SN22 |
| `MACROCOSMOS_API_KEY` | Data Universe, SN13 |
| `CHUTES_API_KEY` | Chutes, SN64 |
| `ITSAI_API_KEY` | It's AI, SN32 (optional) |

`GET /api/health` reports which keys are set, never their values.

## Status

- **Without keys** (the current deployment), the two built-in examples replay subnet responses from `core/fixtures/`. These were written by hand from each subnet's API documentation; they are not recordings. The page says so on the receipt and on every row. The image matching runs for real on the server against real public-domain photographs.
- **With keys,** pasted links, uploads and the real-case examples switch to live subnet calls with no code change. That path is tested against mocked responses only and has not yet been run against the live subnets.
- **Measured:** the matcher on held-out image sets (results in [`matcher/README.md`](matcher/README.md)), and the web, core, matcher and golden test suites in CI.
- **Not yet measured:** hit rate, time gap, end-to-end latency and cost per receipt on the real cases. The protocol and held-out split are in place in [`golden/`](golden/README.md) and wait for live keys.

## Limits

- Headwater can only find what the subnets have indexed. "No earlier copy found" means none within the searched window, not that none exists.
- Facebook, Instagram, TikTok and Telegram are not searched.
- Text is only ever described as "reads as machine-written". No account is called a bot, and no claim is rated true or false.

## Pre-existing work

None. Everything in this repository was written during the hackathon.

## Team and contact

To be filled in by the submitting participant.
