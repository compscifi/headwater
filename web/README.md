# Headwater web

The Headwater site and its server routes: a Next.js 16 app (App Router, TypeScript strict) that deploys to Vercel with no custom server.

The trace pipeline is not wired in yet. `POST /api/trace` validates the input and streams a single `unavailable` event, and the page says so. The pipeline in `../core` will replace `src/server/trace-producer.ts`; the route, the event envelope and the browser hook stay the same.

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

Screenshots of the home page (idle, invalid input, submitted) at 390x844 and 1440x900:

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
| `GET /` | The receipt page: one input (post link, image link or image file) and the receipt. Until `PIPELINE_CONNECTED` in `src/lib/pipeline-status.ts` is true, the receipt opens with "Not connected yet." and describes the pipeline in the future tense. Example chips come from `src/data/chips.json`; the Examples section stays hidden until at least one chip has `"placeholder": false`. |
| `GET /api/health` | `{ ok, version, time, pipeline, subnets: { desearch, dataUniverse, chutes, itsAi } }`. `pipeline` is `"connected"` or `"not connected"`. Each subnet is `{ configured: boolean }`, based on whether its key is set. Key values are never returned. |
| `POST /api/trace` | JSON `{ "link": "<url>" }` or multipart form data with a `file` field (JPEG, PNG, WebP or GIF, up to 4 MB, typed by its leading bytes rather than the declared type). Returns `400` with `{ error }` for invalid input, `429` with `Retry-After` when rate limited, otherwise a `text/event-stream`. |
| `GET /api/raw/[callId]` | Will serve the stored raw subnet response for one call. Returns `404 { "error": "not found" }` for now. |

### Trace events

Each SSE frame is `event: <type>` plus `data: <json>`, where the JSON is one of:

```ts
{ type: "row_started", rowId, label, subnet?: { name, netuid } }
{ type: "row_result", rowId, summary, data?, callIds? }
{ type: "call_recorded", callId, subnet: { name, netuid }, platform?, rawResponseUrl }
{ type: "done" }
{ type: "error", message }
{ type: "unavailable", reason }
```

`done`, `error` and `unavailable` end a trace. The browser hook (`src/app/use-trace.ts`) posts the request, parses the stream (`src/lib/sse.ts`) and folds events into the receipt (`src/lib/receipt-view.ts`). Raw-response links render only when they point at `/api/raw/`.

### Accepted links

Links must be https, with no username, password or port. Post links are rewritten to one canonical form with share-tracking queries dropped.

- X posts: `x.com`, `twitter.com`, `mobile.` variants and the `vxtwitter.com`, `fxtwitter.com`, `fixupx.com`, `fixvx.com` mirrors; `/<user>/status/<id>` (a `/photo/1` suffix is fine) and `/i/web/status/<id>`. Rewritten to `https://x.com/...`.
- Reddit posts: `/r/<sub>/comments/<id>`, `/comments/<id>`, `/gallery/<id>` and `redd.it/<id>` on `reddit.com` and its `www.`, `old.`, `new.`, `np.`, `m.` and `sh.` hosts. App share links (`/r/<sub>/s/<id>`) are accepted as they are; the pipeline follows their redirect.
- Image links: a path ending in `.jpg`, `.jpeg`, `.png`, `.webp` or `.gif` (this covers `i.redd.it` and `preview.redd.it`), or `pbs.twimg.com/media/<id>?format=jpg|png|webp`.

Refused before anything is fetched: IP literals (IPv4 in any notation the URL parser folds, and IPv6), `localhost`, single-label hosts, and `.localhost`, `.local`, `.internal`, `.home.arpa`, `.lan`. This only checks the text of the link. The fetcher in `../core` must resolve DNS and refuse private, loopback, link-local and CGNAT addresses on every request and redirect.

### Rate limit

`/api/trace` allows 10 valid traces per IP per 10 minutes, held in process memory. Invalid input gets its `400` without counting. A refused request gets `429`, `Retry-After` in seconds, and a message with the wait in minutes. On Vercel this is best effort: each function instance counts separately and a cold start resets it. A shared store replaces it before the public demo.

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

The ignore command diffs `HEAD` against `VERCEL_GIT_PREVIOUS_SHA`, the last successful deployment on that branch. When that is empty (a branch's first deployment, or the first commit), it builds. It does not fall back to `HEAD^`, because a branch pushed with several commits would then be judged by its last commit alone. Vercel clones 10 commits deep, so if the previous SHA is older than that, `git diff` errors and the build goes ahead. Every failure builds; only a clean "no changes" result skips. A new branch therefore gets one preview build on its first push. Pushes that only touch `reel/`, `research/`, `critique/` or the root notes skip the deploy.

CI (`.github/workflows/ci.yml`) runs on pull requests, on pushes to `main` and on manual dispatch; Vercel's Git integration does the deploying. Pushes to `lead/*` branches do not trigger it, because the branch's pull request already runs it; open a draft PR for early CI. On a pull request each package job runs only when its paths (or the workflow) changed; on `main` and on dispatch every package on the commit runs. The web job installs with the same `installCommand` Vercel uses, then runs lint, typecheck, tests and a build. The matcher job runs `npm run test:unit` on pull requests and the full `npm test`, with the image corpus, on `main` and on dispatch (25-minute limit); until `matcher/package.json` defines `test:unit`, pull requests fall back to `npm test`. The one check to require before merging is `ci-ok`, which fails when any job fails or is cancelled.

If the site starts reading files outside `web/`, `core/` and `matcher/` (for example `golden/` or a root lockfile), add that path to the `ignoreCommand` pathspec in `vercel.json` and to the `web` filter in `ci.yml`, or changes there will neither deploy nor be tested.

`/api/trace` sets `maxDuration = 60` and runs on the Node.js runtime, which is the default. `cacheComponents` is on, and under it an explicit `runtime` export is a build error.

## Headers

`X-Powered-By` is off. Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, a restrictive `Permissions-Policy`, and a CSP limited to `frame-ancestors`, `base-uri`, `form-action` and `object-src`. A script-source CSP needs nonces and per-request rendering, so it is left out of this skeleton.
