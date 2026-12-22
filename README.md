<p align="center"><img src="docs/headwater-banner.png" alt="Contour lines around a single thin stream rising from a river to its source" width="100%"></p>

# Headwater

*Trace anything upstream.*

Headwater gives a viral post or image an origin receipt. It shows the earliest copy it can find on X and Reddit, what the first poster said it was, how the caption changed on the way down, and who posted matching text next. It also lists earlier web pages about the same thing. Every line that came from a Bittensor subnet links to the raw response of the call that produced it. Earlier copies are confirmed by local image matching, not by a model's guess. It is a receipt, not a truth verdict.

Built for the 2026 Bittensor Global Hackathon, Track 3 (Build with Bittensor Subnets).

![A finished receipt at 1440 px: the earliest confirmed copy, nine months before the traced post, with its subnet tag and raw-call link](web/docs/screenshots/receipt-eiffel-1440x900.png)

## How a trace works

```
input (post link, image link or file)
  └─ Describe     Chutes, SN64: a vision-language model reads the image and writes search queries (strict JSON)
       ├─ Trace        Desearch, SN22 (X posts by date, web pages) + Data Universe, SN13 (X and Reddit posts by date)
       └─ Amplifiers   Desearch, SN22: accounts that posted matching text in the three days after
            └─ Verify  local: perceptual-hash prefilter, ORB keypoints + RANSAC (fixed seed and thresholds),
                       exact-substring quote check, date ordering
                 └─ Drift   Chutes, SN64: how the caption changed between confirmed copies
                      └─ receipt (schema headwater.receipt.v1), streamed to the page as it fills
```

## What each subnet does

| Subnet | Calls | What the receipt uses them for |
| --- | --- | --- |
| **Desearch, SN22** | `GET /twitter` | X posts in five date windows, back to 365 days before the post, and posts with matching text in the three days after it |
| | `GET /twitter/urls`, `GET /desearch/reddit/post/{id}` | Reading the X or Reddit post you paste, and the photos of posts a search returned without them |
| | `GET /twitter/user/posts` | Recent posts from up to three of the largest accounts that posted matching text |
| | `GET /web` | Web search. No dates |
| | `POST /search` | Web index search with a date window that ends the day before the post. Gives the dated pages |
| **Data Universe (Macrocosmos), SN13** | `OnDemandData` | X and Reddit posts over the same year, in two wide searches. Reads an X link when Desearch cannot |
| **Chutes, SN64** | `POST /v1/chat/completions` | A vision-language model describes the image and writes the queries. A text model labels how the caption changed |

Desearch does not search Reddit here: Reddit search is Data Universe only. Web results carry no image, so they are leads and never count as copies.

## Rules it keeps

- **Models propose, local code verifies.** A candidate counts as a copy only when the matcher confirms it is the same image. Quotes count only when they appear word for word, and order comes from post dates.
- **Every subnet row carries its source:** `{platform, subnet, netuid, call_id, raw_response_url}`. The raw response is stored with keys removed and opens from the row.
- **Honest negatives.** When nothing earlier turns up, the receipt says "No earlier copy found in the searched window" and lists every search it ran. When posts came back but could not be compared, it says how many and why, and claims only that none could be confirmed. Facebook, Instagram, TikTok and Telegram are not covered.
- **It's AI (SN32)** adds a "reads as machine-written" check on text. It is built and off by default.

## Repository

| Path | What it is |
| --- | --- |
| [`web/`](web/README.md) | Next.js 16 site and server routes: `POST /api/trace` (event stream), `GET /api/raw/[receiptId]/[callId]`, `GET /api/health`. Deploys to Vercel with no custom server. |
| [`core/`](core/README.md) | The pipeline: typed subnet adapters (fixture and live modes), the step graph, redaction, SSRF-safe image fetch, and the receipt schema. |
| [`matcher/`](matcher/README.md) | Local image matching (pHash/dHash prefilter, pixel check, ORB + RANSAC) in a worker pool with a hard deadline. |
| [`golden/`](golden/README.md) | Fact-checked cases with known origins, fresh negatives, and a harness that scores only matcher-verified hits, with a pre-registered held-out split. |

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

Working prototype, December 2026.

- **Without keys,** the two built-in examples replay subnet responses from `core/fixtures/`. These were written by hand from each subnet's API documentation; they are not recordings. The page says so on the receipt and on every row. The image matching runs for real on the server, on real public-domain photographs and three re-uploads we made from one of them.
- **With all three keys set,** pasted links and uploads run live subnet calls. This is wired and needs no code change: set `DESEARCH_API_KEY`, `MACROCOSMOS_API_KEY` and `CHUTES_API_KEY` in the server environment.
- **Run live so far:** on Dec 22, 2026, two recycled photos posted on X were traced through the live pipeline, and each found an earlier copy that the image matcher confirmed:

  | Traced post | Confirmed earlier copy | Gap | Matcher |
  | --- | --- | --- | --- |
  | Apr 28, 2026, 02:34 UTC | X post with four photos; the second one is the same picture | 1 h 20 min | pHash 0/64, dHash 1/64 |
  | Jul 28, 2026, 09:12 UTC | X post | 18 h 9 min | pHash 0/64, dHash 0/64 |

  They took 66 s and 65 s and cost about $0.05 and $0.06. All Desearch and Chutes calls answered. Data Universe answered its X searches (4 of 4) and never its Reddit ones (0 of 4). These ran from a development machine with its own image downloader, because that network blocks the guarded one; they have not been repeated on the deployed site yet.
- **Not every candidate is compared.** Both traces found more earlier posts than the limit of 40, so their receipts say an earlier copy may exist.
- **Real-case examples** stay off the home page until a live run confirms each one.
- **Measured:** the matcher on held-out image sets (results in [`matcher/README.md`](matcher/README.md)). The web, core, matcher and golden test suites run in CI.
- **Not yet measured:** hit rate, time gap, typical latency and cost per receipt across the real cases. The protocol and held-out split are ready in [`golden/`](golden/README.md).

## Limits

- Headwater can only find what the subnets have indexed. "No earlier copy found" means none within the searched window, not that none exists.
- Facebook, Instagram, TikTok and Telegram are not searched.
- Text is only ever described as "reads as machine-written". No account is called a bot, and no claim is rated true or false.

## Pre-existing work

None. Everything in this repository was written during the hackathon.

## Team and contact

To be filled in by the submitting participant.
