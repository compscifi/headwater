# Headwater

Headwater gives a viral post or image an origin receipt. It shows the earliest copy it can find on X and Reddit, what the first poster said it was, how the caption changed, who posted matching text next, and earlier web pages. Earlier copies are confirmed by local image matching, not a model's guess. It is a receipt, not a truth verdict.

**Live:** [headwater-delta.vercel.app](https://headwater-delta.vercel.app/)

<p align="center"><img src="docs/readme/demo.gif" width="100%" alt="A traced X post by SpencerHakimian, the earlier SecWar post found for it, a wipe between the two identical photos, the match figures (pHash 0/64, dHash 1/64, 3,343 matching points, 215/215 fine cells), and the caption result: Context added."></p>

Built for the 2026 Bittensor Global Hackathon, Track 3 (Build with Bittensor Subnets).

## Bittensor subnets vs. Headwater

| | |
| --- | --- |
| Bittensor subnets | Desearch (SN22): search over X and the web. Data Universe (SN13): X and Reddit posts. Chutes (SN64): vision-language and text models. |
| Headwater | Dated searches across the year before the post. Local perceptual matching that confirms copies ([matcher/](matcher/README.md)). Word-for-word quote checks. Date ordering. Caption drift. A link to the raw call on every subnet row. |

## How a trace works

1. **Describe.** You paste a post link or image link, or drop a file. A vision-language model on Chutes (SN64) reads the image and writes the search queries.
2. **Trace.** Desearch (SN22) searches X in five date windows going back 365 days, plus the web. Data Universe (SN13) searches X and Reddit over the same year.
3. **Amplifiers.** Desearch finds the accounts that posted matching text in the three days after.
4. **Verify.** Local code compares the photos:
   - a pHash and dHash prefilter, then a pixel check
   - ORB keypoints with RANSAC, using a fixed seed and fixed thresholds
   - quotes must be exact substrings of the caption
   - order comes from post dates
5. **Drift.** A text model on Chutes labels how the caption changed between the confirmed copy and the traced post.
6. **Receipt.** The page fills in as each step answers.

<p align="center"><img src="docs/readme/receipt.png" width="100%" alt="The live receipt: Earliest copy found, 1 hour before the post you traced, posted by SecWar on X, 28 Apr 2026. Finished in 89.8 s, 34 copies checked, 1 the same image. Each row links to its raw subnet call."></p>

## Live

https://headwater-delta.vercel.app

| Route | |
| --- | --- |
| `/` | Home: paste a link, drop an image, or open an example |
| `POST /api/trace` | Runs a trace and streams the receipt as events |
| `GET /api/raw/[receiptId]/[callId]` | The raw subnet response behind a row, keys removed |
| `GET /api/demo-image` | Photos for the two built-in examples |
| `GET /api/health` | Which keys are set, never their values |

### A confirmed match on production

Receipt `rcpt_mxy9nvqk_b82fef48`, mode `live`, run on the deployed site on December 22, 2026.

| | |
| --- | --- |
| Traced post | [SpencerHakimian](https://x.com/SpencerHakimian/status/2048953886078038466), 28 Apr 2026, 02:34 UTC: "Kid Rock addresses The Pentagon on the Strait of Hormuz." |
| Earliest confirmed copy | [SecWar](https://x.com/SecWar/status/2048933734204801389), 01:14 UTC, 1 hour 20 minutes earlier: "Joined my friend @KidRock — and some of our great @USArmy Apache pilots — for a ride this morning." |
| Image match | pHash 0/64, dHash 1/64, 3,343 matching points (99.91% inliers), 215/215 aligned fine cells agree |
| Caption drift | `context_added`, from `google/gemma-4-26B-A4B-it-TEE` on Chutes. Both quotes found word for word. |
| Desearch, SN22 | `GET /twitter`, `GET /web`, `POST /search`: 18 of 18 searches answered |
| Data Universe, SN13 | `POST OnDemandData`: X answered 1 of 2, Reddit timed out |
| Chutes, SN64 | 2 of 2 answered |
| Time and cost | About 90 s and $0.057 ($0.0488 reported by the subnets, $0.0082 estimated). No console or request errors. |

The trace found 125 candidates and compared 34. Another 70 earlier ones were not compared, so the receipt says an earlier copy may exist.

<p align="center"><img src="docs/readme/match-proof.png" width="100%" alt="Same image, verified by local code: pHash 0/64 bits apart, dHash 1/64 bits apart, 3,343 matching points with 99.91% inliers, 215/215 aligned fine cells agree."></p>

<p align="center"><img src="docs/readme/caption-drift.png" width="100%" alt="SN64 Chutes compares the captions. The SecWar quote and the SpencerHakimian quote are both marked Quote verified. Result: Context added."></p>

## What each subnet does

| Subnet | Calls | Use |
| --- | --- | --- |
| Desearch, SN22 | `GET /twitter` | X posts by date window, and matching text in the three days after |
| | `GET /twitter/urls`, `GET /desearch/reddit/post/{id}` | Reads the post you paste, and photos missing from search results |
| | `GET /twitter/user/posts` | Recent posts from up to three of the largest matching accounts |
| | `GET /web`, `POST /search` | Web pages. `POST /search` takes a date window and gives the dated ones |
| Data Universe, SN13 | `POST OnDemandData` | X and Reddit posts by date. The only Reddit search |
| Chutes, SN64 | `POST /v1/chat/completions` | Describes the image, writes the queries, labels caption drift |

Web results carry no image, so they are leads and never count as copies.

## Rules it keeps

- **Models propose, local code verifies.** A candidate is a copy only when the matcher confirms the image.
- **Every subnet row links its raw response.** Keys are removed before it is stored.
- **Honest negatives.** If nothing turns up, the receipt says "No earlier copy found in the searched window" and lists every search. If posts could not be compared, it says how many and why.
- **No bot labels.** A "reads as machine-written" text check on It's AI (SN32) is built and off by default.

<p align="center"><img src="docs/readme/home.png" width="100%" alt="The Headwater home page: a box to paste a post link, two offline examples, the three subnets a live trace calls, and a key for reading a receipt."></p>

## Repository

| Path | |
| --- | --- |
| [web/](web/README.md) | Next.js site and API routes, deployed on Vercel |
| [core/](core/README.md) | Trace pipeline, subnet adapters, key redaction, receipt schema |
| [matcher/](matcher/README.md) | Local image matching in a worker pool with a hard deadline |
| [golden/](golden/README.md) | Fact-checked cases with known origins, and the scoring harness |

## Run locally

You need Node 24. From a clean clone, no keys needed:

```sh
git clone <repository URL> headwater && cd headwater
(cd web && npm ci && npm ci --prefix ../core && npm ci --prefix ../matcher)
(cd web && npm run dev)   # http://localhost:3000
```

Without keys, the two built-in examples work and live traces are off. For live traces, copy `web/.env.example` to `web/.env.local` and fill in the keys. All are server-only.

| Variable | Subnet |
| --- | --- |
| `DESEARCH_API_KEY` | Desearch, SN22 |
| `MACROCOSMOS_API_KEY` | Data Universe, SN13 |
| `CHUTES_API_KEY` | Chutes, SN64 |
| `ITSAI_API_KEY` | It's AI, SN32 (optional; read only when `ITSAI_ENABLED=1`) |

## Tests

All offline, after the install above:

```sh
(cd core && npm test)
(cd web && npm test && npm run build)
(cd matcher && npm run test:unit)
(cd golden/harness && npm ci && npm test)
```

## Status

Checkpoint #2, December 2026. Final submission is January 19, 2027.

- **Working:** live traces on the deployed site, with the confirmed match above.
- **Built-in examples are offline.** Their subnet responses were written by hand from each subnet's API docs. They are not recordings, and the page says so. The image matching on them runs for real.
- **Measured:** the matcher, on held-out image sets ([results](matcher/README.md#measured-results)).
- **Not yet measured:** hit rate, time gap, typical latency and cost per receipt across the real cases. The protocol is ready in [golden/](golden/README.md).

## Limits

- Headwater finds only what the subnets have indexed. "No earlier copy found" does not mean none exists.
- Data Universe's Reddit search has not answered in a confirmed live run yet.
- Facebook, Instagram, TikTok and Telegram are not searched.
- No claim is rated true or false.

## AI usage

AI coding assistants helped write the code, tests, docs and demo video. The product itself uses models on Chutes (SN64): a vision-language model describes images and writes queries, and a text model labels caption drift.

## Pre-existing work

None. Everything in this repository was written during the hackathon.

## License

MIT. See [LICENSE](LICENSE).
