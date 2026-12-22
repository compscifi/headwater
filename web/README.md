# Headwater web

The Headwater site and its server routes: a Next.js 16 app (App Router, TypeScript strict) that deploys to Vercel with no custom server.

`POST /api/trace` runs the real pipeline from `../core` and the real image matcher from `../matcher`, and streams the result.

**Without subnet keys the site replays offline subnet data.** The search results and model answers for the two examples (`demo-eiffel`, `demo-fresh`) are fixtures in `core/fixtures/`, written by hand from the subnets' API documentation. They are not real responses and not recordings, and every receipt carries a banner and an "offline" tag on each row saying so. The images are real public-domain photographs, except that three of the Eiffel re-uploads are copies we made of one real scan (a crop, a blurred resize and a bordered frame, by `core/scripts/derive-demo-images.mjs`). The image matching runs for real on the server (ORB keypoints and RANSAC, or a perceptual-hash prefilter plus a pixel check), so its verdicts are genuine. A pasted link gets a notice that live subnet calls are not switched on, and nothing is traced.

**With `DESEARCH_API_KEY`, `MACROCOSMOS_API_KEY` and `CHUTES_API_KEY` set,** pasted links and uploads run live subnet calls with no code change. One full live trace has been run through the app (Dec 21, 2026); see Status in the root README for what it did and did not show. The home page lists only examples that can run: a real-post example from the golden set appears once keys are set and a live run has confirmed it.

## Run

Requires Node 24.

```sh
npm install
npm run dev          # http://localhost:3000
npm run build        # production build
npm start            # serve the production build
npm run lint
npm run typecheck
npm test             # vitest
```

Screenshots at 390x844 and 1440x900 (home idle, home invalid input, and the Eiffel and fresh-photo receipts as viewport captures that land on the answer; the `-full.png` files are full-page captures for internal QA):

```sh
npm run build && npm start &
node scripts/screenshots.mjs http://localhost:3000 docs/screenshots
```

The script drives `/usr/bin/google-chrome` through `puppeteer-core`; set `CHROME_PATH` to use another binary.

## Environment

Names only; see `.env.example`. All four are server-only and optional. Without them the site runs and `/api/health` reports each as not configured.

| Variable | Subnet |
| --- | --- |
| `DESEARCH_API_KEY` | Desearch, SN22 |
| `MACROCOSMOS_API_KEY` | Data Universe, SN13 |
| `CHUTES_API_KEY` | Chutes, SN64 |
| `ITSAI_API_KEY` | It's AI, SN32 (optional) |

Every module that reads `process.env` imports `server-only`, so importing one from a client component fails the build. `VERCEL_GIT_COMMIT_SHA` is set by Vercel and reported as `version`.

## Routes

| Route | What it does |
| --- | --- |
| `GET /` | The receipt page: one input (post link, image link or image file), the examples and the receipt. Examples come from `src/data/chips.json` (offline scenarios) and `../golden/chips.json` (real posts) on the server, and only the ones that can run are sent; the page and chip list carry ids and labels, never the links. The input line of a chip-started receipt shows the chip's label; the link is sent to Desearch (SN22), and to Data Universe (SN13) if Desearch cannot read it, so it appears in the receipt's input field, its call records and raw calls. |
| `GET /api/health` | `{ ok, version, time, pipeline, subnets: { desearch, dataUniverse, chutes, itsAi } }`. `pipeline` is `"connected"`; `mode` is `"sample"` (no keys) or `"live"`. Each subnet is `{ configured: boolean }`, based on whether its key is set. Key values are never returned. |
| `POST /api/trace` | JSON `{ "link": "<url>" }`, JSON `{ "chip": "<example id>" }`, or multipart form data with a `file` field (JPEG, PNG, WebP or GIF, up to 4 MB, typed by its leading bytes rather than the declared type). Returns `400` with `{ error }` for invalid input, `429` with `Retry-After` when rate limited, otherwise a `text/event-stream`. |
| `GET /api/raw/[receiptId]/[callId]` | The stored raw subnet response for one call, keys scrubbed, as JSON. Held in the instance's memory for 30 minutes (400 documents), so it can 404 on another instance; see "Raw responses on serverless". |

### Trace events

Each SSE frame is `event: <type>` plus `data: <json>`, where the JSON is one of:

```ts
{ type: "receipt_started", receiptId, source: "sample" | "live" }
{ type: "row_started", rowId, label, subnet?: { name, netuid } }
{ type: "row_result", rowId, summary, data?, callIds? }
{ type: "call_recorded", callId, subnet: { name, netuid }, platform?, rawResponseUrl, raw? }
{ type: "done", receipt? }   // receipt: the core receipt, schema headwater.receipt.v1
{ type: "error", message }
{ type: "unavailable", reason }
```

`done`, `error` and `unavailable` end a trace. The browser hook (`src/app/use-trace.ts`) posts the request, parses the stream (`src/lib/sse.ts`) and folds events into the receipt (`src/lib/receipt-view.ts`). Raw-response links render only when they point at `/api/raw/`.

### Raw responses on serverless

Every subnet call on a receipt can be opened from the page: a row links each call behind it, and the Searched section lists every search request with its own link (a test checks that no recorded call is left out). A row that made no call says so and carries no subnet tag. A serverless instance can be recycled between the stream and a later click, and a second instance cannot see the first one's memory, so a link served from memory alone would sometimes 404. Each `call_recorded` event therefore carries the redacted raw document, and the page opens it from that copy as a downloaded-in-the-browser JSON tab. `/api/raw/<receipt>/<call>` also serves the same document from a per-instance cache (30 minutes, 400 documents) for copied links and curl. No storage service is signed up for; a blob store implementing core's two-method `RawStore` would replace the cache if a permanent link is needed.

### How the function is built

- `core/` is bundled with the app (tsconfig path `@headwater/core`). It builds its fixture folder from a path join, not from `new URL(..., import.meta.url)`, which the bundler cannot resolve, and the app passes the folder explicitly (`src/server/paths.ts`).
- `matcher/` is **not** bundled. Its worker pool starts a `Worker` from its own file, which a bundled chunk is not. `src/server/matcher.ts` loads `matcher/src/index.ts` with a native `import()` that the bundler ignores; Node 24 runs the TypeScript directly. `outputFileTracingIncludes` in `next.config.ts` ships `core/fixtures`, `matcher/src` and the matcher's production dependencies (sharp with its native binary, OpenCV.js) with `/api/trace`. The pool is created on the first comparison, one per instance, at most 3 workers (`HW_POOL`, default 2).
- Evidence of what ships: `.next/server/app/api/trace/route.js.nft.json` after `npm run build` lists 572 files: `core/fixtures` (demo images included), `matcher/src/*`, and `matcher/node_modules/{sharp,@img,@techstark,@emnapi,detect-libc,semver,tslib}`. The page, health and raw routes do not carry the matcher. Not yet measured on Vercel itself (no deploy from this branch); the first deploy must be checked with one example trace and the function's file list.

### Accepted links

Links must be https, with no username, password or port. Post links are rewritten to one canonical form with share-tracking queries dropped.

- X posts: `x.com`, `twitter.com`, `mobile.` variants and the `vxtwitter.com`, `fxtwitter.com`, `fixupx.com`, `fixvx.com` mirrors; `/<user>/status/<id>` (a `/photo/1` suffix is fine) and `/i/web/status/<id>`. Rewritten to `https://x.com/...`.
- Reddit posts: `/r/<sub>/comments/<id>`, `/comments/<id>`, `/gallery/<id>` and `redd.it/<id>` on `reddit.com` and its `www.`, `old.`, `new.`, `np.`, `m.` and `sh.` hosts. App share links (`/r/<sub>/s/<id>`) are accepted as they are; the pipeline follows their redirect.
- Image links: a path ending in `.jpg`, `.jpeg`, `.png`, `.webp` or `.gif` (this covers `i.redd.it` and `preview.redd.it`), or `pbs.twimg.com/media/<id>?format=jpg|png|webp`.

Refused before anything is fetched: IP literals (IPv4 in any notation the URL parser folds, and IPv6), `localhost`, single-label hosts, and `.localhost`, `.local`, `.internal`, `.home.arpa`, `.lan`. This only checks the text of the link. The fetcher in `../core` must resolve DNS and refuse private, loopback, link-local and CGNAT addresses on every request and redirect.

### Rate limit

`/api/trace` allows 10 valid traces per IP per 10 minutes, held in process memory. Invalid input gets its `400` without counting. A refused request gets `429`, `Retry-After` in seconds, and a message with the wait in minutes. On Vercel this is best effort: each function instance counts separately and a cold start resets it. No shared store is signed up for. The key is the caller's address from `x-vercel-forwarded-for` (set by Vercel, not forgeable by the client), then `x-real-ip`, then the first `x-forwarded-for` hop for other hosts.

## Vercel settings

| Setting | Value | Where it lives |
| --- | --- | --- |
| Framework preset | Next.js | dashboard (auto-detected) |
| Root directory | `web` | dashboard |
| Include files outside the root directory in the Build Step | on | dashboard (on by default; must stay on once the site imports `../core` and `../matcher`) |
| Build command | default (`next build`) | dashboard default |
| Install command | `npm ci` in `web/`, then `npm ci --prefix` in `../core` and `../matcher` for each one whose `package.json` is on the commit (a missing lockfile then fails `npm ci` loudly) | code: `installCommand` in `vercel.json`. The site imports their sources, and their bare imports (`zod`, `sharp`) resolve from their own `node_modules`, not from `web/node_modules` |
| Node.js version | 24.x | code: `engines.node` in `package.json` overrides the dashboard |
| File tracing root | repo root | code: `outputFileTracingRoot` in `next.config.ts`, so files imported from `../core` and `../matcher` ship with the functions |
| Ignored build step | skip when nothing under `web/`, `core/` or `matcher/` changed | code: `ignoreCommand` in `vercel.json` |
| Environment variables | `DESEARCH_API_KEY`, `MACROCOSMOS_API_KEY`, `CHUTES_API_KEY`, `ITSAI_API_KEY` (server-side) | dashboard |

The ignore command diffs `HEAD` against `VERCEL_GIT_PREVIOUS_SHA`, the last successful deployment on that branch. When that is empty (a branch's first deployment, or the first commit), it builds. It does not fall back to `HEAD^`, because a branch pushed with several commits would then be judged by its last commit alone. Vercel clones 10 commits deep, so if the previous SHA is older than that, `git diff` errors and the build goes ahead. Every failure builds; only a clean "no changes" result skips. A new branch therefore gets one preview build on its first push. Pushes that only touch `docs/`, the root files or `golden/` (except `golden/chips.json`) skip the deploy.

CI (`.github/workflows/ci.yml`) runs on pull requests, on pushes to `main` and on manual dispatch; Vercel's Git integration does the deploying. Pushes to `lead/*` branches do not trigger it, because the branch's pull request already runs it; open a draft PR for early CI. On a pull request each package job runs only when its paths (or the workflow) changed; on `main` and on dispatch every package on the commit runs. The web job installs with the same `installCommand` Vercel uses, then runs lint, typecheck, tests and a build. The matcher job runs `npm run test:unit` on pull requests and the full `npm test`, with the image corpus, on `main` and on dispatch (25-minute limit); until `matcher/package.json` defines `test:unit`, pull requests fall back to `npm test`. The one check to require before merging is `ci-ok`, which fails when any job fails or is cancelled.

If the site starts reading files outside `web/`, `core/` and `matcher/` (for example `golden/` or a root lockfile), add that path to the `ignoreCommand` pathspec in `vercel.json` and to the `web` filter in `ci.yml`, or changes there will neither deploy nor be tested.

`/api/trace` sets `maxDuration = 120` and runs on the Node.js runtime, which is the default. `cacheComponents` is on, and under it an explicit `runtime` export is a build error. A live trace takes about 65 s and stops itself at 110 s. More than 60 s on the Hobby plan needs Fluid compute, which `vercel.json` turns on (`"fluid": true`).

## Headers

`X-Powered-By` is off. Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, a restrictive `Permissions-Policy`, and a CSP limited to `frame-ancestors`, `base-uri`, `form-action` and `object-src`. A script-source CSP needs nonces and per-request rendering, so it is left out of this skeleton.
