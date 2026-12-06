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
| `GET /` | The receipt page: one input (post link, image link or image file), example chips from `src/data/chips.json`, and the receipt. Chips marked `"placeholder": true` render disabled. |
| `GET /api/health` | `{ ok, version, time, subnets: { desearch, dataUniverse, chutes, itsAi } }`. Each subnet is `{ configured: boolean }`, based on whether its key is set. Key values are never returned. |
| `POST /api/trace` | JSON `{ "link": "<url>" }` or multipart form data with a `file` field (JPEG, PNG, WebP or GIF, up to 4 MB). Returns `400` with `{ error }` for invalid input, `429` with `Retry-After` when rate limited, otherwise a `text/event-stream`. |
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

- X posts: `x.com` or `twitter.com`, `/<user>/status/<id>`
- Reddit posts: `reddit.com/r/<sub>/comments/<id>` and `redd.it/<id>`
- Image links: any http(s) URL whose path ends in `.jpg`, `.jpeg`, `.png`, `.webp` or `.gif`

### Rate limit

`/api/trace` allows 10 requests per IP per 10 minutes, held in process memory. On Vercel this is best effort: each function instance counts separately and a cold start resets it. A shared store replaces it before the public demo.

## Vercel settings

| Setting | Value |
| --- | --- |
| Framework preset | Next.js |
| Root directory | `web` |
| Build command | default (`next build`) |
| Install command | default (`npm install`) |
| Node.js version | 24.x (also pinned in `package.json` `engines`) |
| Environment variables | `DESEARCH_API_KEY`, `MACROCOSMOS_API_KEY`, `CHUTES_API_KEY`, `ITSAI_API_KEY` (server-side) |

`/api/trace` sets `maxDuration = 60` and runs on the Node.js runtime, which is the default. `cacheComponents` is on, and under it an explicit `runtime` export is a build error.

## Headers

`X-Powered-By` is off. Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, a restrictive `Permissions-Policy`, and a CSP limited to `frame-ancestors`, `base-uri`, `form-action` and `object-src`. A script-source CSP needs nonces and per-request rendering, so it is left out of this skeleton.
