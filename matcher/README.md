# @headwater/matcher

Decides whether a candidate image is a copy of the viral image. Models propose candidates; this package checks them with deterministic local code. The same two files always produce the same evidence, whichever order they are passed in.

```ts
import { verifyMatch } from "@headwater/matcher";

const evidence = await verifyMatch(viralBytesOrUrl, candidateBytesOrUrl);
// A phone screenshot of a post against the original photo:
// {
//   method: "orb_ransac",
//   phash_distance: 22, dhash_distance: 18,
//   inliers: 297, inlier_ratio: 0.9519,
//   verified: true,
//   reason: "same image, or a frame shot moments apart from the same spot: keypoint match, 297 RANSAC inliers of 312 matches (95%), consistent homography, aligned pixels agree in 32/32 cells"
// }
// The same text-post template around two different thumbnails (hashes 2/64 and 4/64 apart):
// {
//   method: "none", verified: false,
//   reason: "not confirmed as the same image: pHash 2/64, dHash 4/64; 2385 RANSAC inliers of 2395 matches (100%); hashes are close but aligned pixels differ in 8/136 fine cells (largest region 8 cells); ..."
// }
```

## What "verified" means

`verified: true` means: **the same image, or a frame shot moments apart from the same spot.** It never means "the same file". The evidence cannot tell a re-upload from a second frame taken by the same camera a few seconds later, or a zoomed shot of a distant scene a minute later from the same standpoint (see "Limits"). Every verified `reason` starts with that sentence (`VERIFIED_MEANING`), so the receipt can show it as is.

`verified: false` means "not confirmed", not "different". A low-texture photo that was cropped or screenshotted is often a miss. That is the safe direction: a false "earlier copy" is the worst failure the product can have.

## API

| Export | What it does |
| --- | --- |
| `verifyMatch(viral, candidate, opts?) => Promise<MatchEvidence>` | The pipeline contract. Inputs are `Buffer`, `Uint8Array`, a URL string or a `URL`. |
| `verifyMatchDetailed(...) => Promise<MatchDetails>` | The same decision plus hashes (hex), keypoint evidence in both directions, the fine pixel checks, timings and `config_version`. |
| `prepareImage(bytes)` and `comparePrepared(viral, candidate)` | Decode the viral image once and compare it with many candidates. ORB features are computed once per prepared image. |
| `MATCH_CONFIG` | Every threshold, in one object (`src/config.ts`). |
| `VERIFIED_MEANING` | The sentence above. |
| `ImageInputError` | Thrown for every input that could not be checked: invalid URL, refused host, DNS, connect, TLS or HTTP failure, timeout, oversize, undecodable bytes. The original error is in `cause`. Treat it as "could not check", never as "not a copy". |

`MatchEvidence` is `{ method, phash_distance, dhash_distance, inliers, inlier_ratio, verified, reason }`. `method` is `perceptual_hash` or `orb_ransac` when verified and `none` when not. `inliers` and `inlier_ratio` come from the weaker of the two directions.

### URL inputs

- `http` and `https` only; at most 3 redirects; one 8 s timeout covering every hop and the body; a 10 MB cap (the declared length first, then the streamed byte count).
- Each hop resolves its hostname once and is refused if **any** resolved address is not public unicast. IPv6 is allowlisted to global unicast `2000::/3` minus `2001::/23`, `2001:db8::/32`, `2002::/16` and `3fff::/20`. That refuses `::`, `::1`, IPv4-mapped `::ffff:0:0/96`, NAT64 `64:ff9b::/96`, ULA, link-local and multicast. Refused IPv4 ranges: `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4` and `240/4`. Decimal and hex IPv4 forms are normalised by the URL parser first.
- The connection goes to the address that was checked (a pinned `lookup` on `node:http`/`node:https`; TLS still verifies the hostname), so a second DNS answer cannot swap in a private address. Redirect targets go through the same check.
- `opts` overrides `maxBytes` and `timeoutMs`. `resolve` replaces the system resolver, and `allowAddresses` exempts exact addresses; both exist for tests.

## Algorithm

1. **Decode and normalise** (sharp/libvips): JPEG, PNG, WebP, GIF (first frame), AVIF and so on; EXIF orientation applied; alpha flattened onto white; a 40 MP decode cap; converted to grey.
2. **Perceptual hashes** (`src/hash.ts`): pHash (32×32 grey, 2-D DCT-II, the low 8×8 block against the median of its 63 AC coefficients, DC bit always 0) and dHash (9×8 grey, "right neighbour is brighter"), compared by Hamming distance. **Hashes are only a prefilter.**
3. **Keypoints** (OpenCV.js 5.0, WASM) on a grey copy with a long side of at most 800 px, computed once per image: ORB detects up to 8000 keypoints, and the strongest 2500 are kept with an equal share per cell of an 8×8 grid, so bold text in a screenshot cannot take the whole budget. Matching is brute-force Hamming 2-NN with Lowe's ratio test at 0.75.
4. **RANSAC homography** (`cv.findHomography`, 5 px reprojection, 2000 iterations, 0.995 confidence). It must look like a copy: no mirroring, isotropic scale between 0.1 and 10, anisotropy ≤ 3, mild perspective, and a convex projected outline.
5. **Coarse photometric check**: both images area-averaged to 160 px, the candidate warped onto the viral image, an 8×8 grid scored by normalised cross-correlation (a cell agrees at NCC ≥ 0.6). Flat cells, cells mostly outside the overlap and cells mostly rendered UI are skipped. This step tells "same photo in two apps' chrome" (a copy) apart from "same chrome around two photos" (not a copy).
6. **Fine pixel check** (`fineAgreement`): both images brought to the same pixel density (never finer than the coarser image, viral long side at most 320 px) and lightly blurred. The candidate is warped onto the viral image and scored in 16 px cells, **text and UI included**. A cell disagrees at NCC < 0.5, or when it is textured on one side and flat on the other. The result is the disagreeing count and the largest connected group of disagreeing cells.
7. **Decision**, made in each direction:
   - **Near duplicate** (`perceptual_hash`): pHash ≤ 10 and dHash ≤ 10, **and** the fine check passes under the better of two alignments (corner-to-corner scaling, or the RANSAC homography): no disagreeing group larger than 2 cells and at most 3% of cells disagreeing. A shared template around a different photo fails here and falls through to the keypoint rules.
   - **Keypoint match** (`orb_ransac`): inliers ≥ 25, ratio ≥ 0.4, the inliers' bounding box covers ≥ 5% of both images, a sane homography, ≥ 6 coarse photo cells compared and ≥ 55% of them agreeing.
   - **Low-texture keypoint match** (`orb_ransac`), for smoke, sky and night shots where inliers sit on the little texture there is: inliers ≥ 50, ratio ≥ 0.8, a sane homography, spread ≥ 1%, and the fine check over the overlap with ≥ 10 cells, ≤ 5% disagreeing and no disagreeing group larger than 2 cells.
8. **Symmetry**: the pair is judged with each image as the viral one, and it is verified only when **both** directions pass. Swapping the arguments gives the same verdict, method, distances, inliers and inlier ratio, and the two directions' keypoint evidence trade places (tested on every in-sample pair). The `reason` text may describe the other direction.

Every number above lives in `src/config.ts` with the measurement behind it. If you change one, bump `MATCH_CONFIG.version` (now `matcher/v2`), re-run `npm run eval`, and report the held-out sets again without tuning on them.

## Measured results

Three corpora, reported separately. Only the first was used to pick thresholds; the critic's set was used to diagnose; the sealed set was fixed (commit `258f45e`) before any v2 change and run once, after the thresholds were frozen. A "directed pair" is one argument order. Since v2 is symmetric, both orders of a pair always agree.

| Corpus | Directed pairs | TP | FN | TN | FP | Precision | Recall | FP rate | FP outside the same-standpoint class |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| In-sample (tuning) | 327 | 167 | 0 | 160 | 0 | 100% | 100% | 0% | 0 of 160 |
| Critic held-out (diagnosis) | 244 | 110 | 19 | 105 | 10 | 91.7% | 85.3% | 8.7% | 0 of 100 |
| Sealed held-out (never tuned on) | 337 | 182 | 16 | 130 | 9 | 95.3% | 91.9% | 6.5% | 0 of 123 |

For comparison, v1 scored TP 112, FN 17, TN 101, FP 14 on the critic set and TP 184, FN 14, TN 124, FP 15 on the sealed set. v2 removes the 3 template false positives and one handheld direction on the critic set, and the 3 quote-card template pairs and 3 creek-frame pairs on the sealed set. It loses 2 recall pairs on each held-out set.

**Every remaining false positive on both held-out sets is the same-standpoint class**: fixed-camera frames seconds apart (8 on the critic set, 7 on the sealed set) and a zoomed or panned re-shot of a distant scene from the same spot a minute or less later (2 and 2). That is what the verified wording discloses. Outside that class there are no false positives on any corpus.

### In-sample corpus (`npm run eval`)

Each of 13 transforms is applied to 6 base photos and compared in both directions with its original. Added to those: cross-app screenshot pairs, three real copies found on Commons, a text-only post re-uploaded, same-scene hard negatives, every unrelated pair of originals, each transform against a different photo, and the adversarial pairs: two different photos in identical app chrome, under an identical caption, or as the thumbnail of an identical text post. The text-post template pairs reach pHash 0 to 6 and dHash 0 to 4; v1 would have confirmed all six on hashes alone. Corpus and licences: `test-images/SOURCES.md`.

```
category                                n  TP  FN  TN  FP  decided by
+ recompress-q20 (both directions)     12  12   0   0   0  perceptual_hash
+ resize-50                            12  12   0   0   0  perceptual_hash
+ webp-q50                             12  12   0   0   0  perceptual_hash
+ exif-orientation                     12  12   0   0   0  perceptual_hash
+ crop-60                              12  12   0   0   0  orb_ransac
+ border-white                         12  12   0   0   0  orb_ransac
+ letterbox-black                      12  12   0   0   0  orb_ransac
+ caption-bar                          12  12   0   0   0  orb_ransac
+ screenshot (dark app)                12  12   0   0   0  orb_ransac
+ screenshot-light (second app)        12  12   0   0   0  orb_ransac
+ rotate-3                             12  12   0   0   0  orb_ransac
+ png-alpha                            12  12   0   0   0  orb_ransac
+ chain (crop, caption, 2x JPEG)       12  12   0   0   0  orb_ransac
+ screenshot vs other app's screenshot  6   6   0   0   0  orb_ransac
+ real copy on Commons                  3   3   0   0   0  both
+ text-only post re-uploaded            2   2   0   0   0  perceptual_hash
- same scene, different photo           3   0   0   3   0  -
- unrelated photos                     49   0   0  49   0  -
- transform vs other photo             78   0   0  78   0  -
- shared text-post template, other thumbnail  6  0  0  6  0  -
- shared UI chrome                     12   0   0  12   0  -
- shared caption text                  12   0   0  12   0  -

327 pairs, 0 wrong.
```

### Critic held-out set (not in the repo)

22 public-domain Commons files and 4 frames from a public-domain NPS tripod video, with 11 transforms the critic designed (`/tmp/hw-critic/` on the build box). The critic's totals exclude expected misses (mirror, a 35% centre crop, and a small photo inside a text post or on a black square) and count the 12% darkening stress case as a miss.

```
category                                   n  TP FN TN FP
+ crop-42-offcentre                        14  12  2  .  .
+ crop-9x16-story                          14  12  2  .  .
+ jpeg-q8-480                              14  12  2  .  .
+ screenshot-light-rounded (+ watermark)   14  10  4  .  .
+ meme-overlay-oswald                      14  12  2  .  .
+ chain-2-reuploads                        14  12  2  .  .
+ colour-filter-warm                       14  14  0  .  .
+ blurfill-square                          14  12  2  .  .
+ rotate-7                                 14  14  0  .  .
+ darkened to 12% (stress)                  3   0  3  .  .
- transform vs other photo                 77   .  . 77  0
- same landmark, other photographer         6   .  .  6  0
- same photographer, 1 min apart (handheld) 6   .  .  4  2
- same photographer, 14 s / minutes / same minute  8 . . 8 0
- tripod video frames 0.2 s / 1 s / 5 s     6   .  .  0  6
- burst frame re-uploaded                   3   .  .  1  2
- same text-post template, other thumbnail  3   .  .  3  0
- two photos darkened / tiny on black       6   .  .  6  0
TOTAL                                     244 110 19 105 10
```

10 of the 19 misses are the Hughes Fire whirl (smoke and sky); 3 are the darkening stress case.

### Sealed held-out set (`npm run sealed:fetch`, `npm run sealed:eval`)

13 public-domain and CC0 Commons photos (lava at night, a dust storm, earthquake rubble, fireworks, a flooded street, a stadium crowd, snow, an underwater shark) and frames from two NPS tripod videos (a waterfall, a creek pour-off). The images are fetched by script into `test-images/sealed/` and are not committed; the list is `scripts/sealed/corpus.ts`. Transforms differ from both other sets: a dark-theme post screenshot, a 9:16 story with a sticker over the photo, a 320 px q60 thumbnail, greyscale WebP q30, a left-half crop, a 4:5 crop, sharpen plus contrast, a news lower-third and logo over the photo, a 5% shear, a three-step re-upload chain, and a branded news frame. Negatives add same-event photos, fixed-camera frames 0.5 to 10 s apart, and quote cards, branded frames and screenshot chrome around other photos. Two "stress" transforms are reported but not counted: the photo as one tile of a 2×2 collage, and as a 240 px inset on a quote card.

```
category                                 n  TP  FN  TN  FP  verified by
+ dark-screenshot                       18  16   2   .   .  orb_ransac
+ story-sticker                         18  12   6   .   .  orb_ransac
+ thumb-320-q60                         18  18   0   .   .  orb_ransac
+ grey-webp-q30                         18  18   0   .   .  perceptual_hash
+ crop-left-half                        18  16   2   .   .  orb_ransac
+ crop-4x5                              18  18   0   .   .  orb_ransac
+ sharpen-contrast                      18  18   0   .   .  perceptual_hash,orb_ransac
+ news-lower-third                      18  16   2   .   .  orb_ransac
+ shear-5                               18  18   0   .   .  perceptual_hash,orb_ransac
+ chain-3-reuploads                     18  16   2   .   .  orb_ransac
+ collage-2x2 (stress)                  18  12   6   .   .  orb_ransac
+ quote-card (stress)                   18   0  18   .   .
+ branded-frame                         18  16   2   .   .  orb_ransac
- transform vs other photo             108   .   . 108   0
- same event, other photo                8   .   .   6   2  orb_ransac
- fixed camera, 0.5 s apart              4   .   .   2   2  perceptual_hash
- fixed camera, 1 s apart                2   .   .   2   0
- fixed camera, 2 s apart                4   .   .   2   2  perceptual_hash
- fixed camera, 10 s apart               2   .   .   0   2  perceptual_hash
- fixed camera frame, re-uploaded        2   .   .   1   1  perceptual_hash
- same quote-card, other photo           3   .   .   3   0
- same branded-frame, other photo        3   .   .   3   0
- same dark-screenshot, other photo      3   .   .   3   0

TOTAL (core) TP 182 FN 16 TN 130 FP 9
```

12 of the 16 misses are the dust-storm photo. The 2 "same event" false positives are two stadium shots taken from the same balcony moments apart with a slight pan; the waterfall frames account for the 7 fixed-camera ones, while the creek frames were all rejected.

### Determinism and symmetry

`npm test` runs the whole in-sample corpus three times: once, again to require identical evidence (every field except timings), and with the arguments swapped to require the same verdict, method, inliers and inlier ratio, with the forward keypoint evidence equal to the reverse evidence of the swapped run. It also runs keypoint matching with `cv.setRNGSeed` at 1, 0x5eed and 987654321 and requires identical results; OpenCV's RANSAC builds its own RNG from a constant seed. ORB, brute-force matching, the hashes and the pixel checks have no randomness, keypoint ties are broken by position, and nothing is parallelised.

## Running on Vercel

Measured on Linux x64, Node 24.22, on a shared build box (load average 3 to 8):

| | |
| --- | --- |
| Function file set traced with `@vercel/nft` from `dist/index.js` | 19.9 MB (libvips 18.9 MB plus sharp), not counting the Node binary nft also lists. `opencv.js` (13 MB) is loaded through `createRequire` and nft does not follow that, so include it explicitly (below). Total about 33 MB; the limit is 250 MB unzipped. No dependency was added in v2. |
| Cold start: import, OpenCV.js init, first match | 0.70 to 0.87 s over 5 fresh processes (OpenCV.js init 231 to 356 ms) |
| One `verifyMatch`, both images decoded, both directions | CPU median 404 ms, p95 502 ms over 40 pairs (v1: 253 and 302 ms, one direction) |
| Resident memory | about 190 MB after the first match, 333 MB after 40 |

**Open issue: rare long OpenCV.js calls.** In 4 of 9 full passes over the in-sample corpus (about 5,900 keypoint matches in all), one match took 13 to 137 s of CPU, on a different pair each time; CPU time equals wall time, so this is computation, not host scheduling. A CPU profile puts it inside one OpenCV.js WASM function called from `matchFeatures`. The evidence was identical to the normal runs, and the same pair matched in about 130 ms when re-run alone. Three v1 passes (981 matches) showed none, which is too few to say whether v2 made it more likely. Until it is fixed, run `verifyMatch` with a deadline in the caller (a worker thread that can be terminated) and report "could not check" when it expires.

OpenCV.js is the single-file build: the WASM is embedded in `opencv.js`, so no `.wasm` file has to be served. sharp ships prebuilt `linux-x64` glibc binaries, which match Vercel's Node runtime. No install scripts are needed (`--ignore-scripts` works).

In a Next.js app:

```js
// next.config.mjs
export default {
  transpilePackages: ["@headwater/matcher"], // the package exports TypeScript source
  serverExternalPackages: ["sharp", "@techstark/opencv-js"], // keep the 13 MB opencv.js out of the bundle
  // for example; check the deployed function's file list for opencv.js
  outputFileTracingIncludes: { "/api/**/*": ["./node_modules/@techstark/opencv-js/dist/opencv.js"] },
};
```

Use the Node.js runtime, not Edge, and give the route at least 1024 MB of memory. A consumer that cannot transpile TypeScript can run `npm run build` and import `@headwater/matcher/dist`.

## Limits

- **Frames shot moments apart from a fixed camera are confirmed.** Tripod and burst frames 0.2 to 10 s apart verified in 6 of 6 directed pairs on the critic set and in the waterfall clip on the sealed set (the creek clip, with more motion, was rejected). Aligned and compared in 16 px cells at 400 px, such frames differ less than genuine re-uploads do (1 to 6 of about 336 cells disagree, against up to 85 for a q8 JPEG copy), so no threshold separates them without losing real copies. Hence the verified wording.
- **A zoomed or panned re-shot of a distant scene from the same standpoint, a minute or less later, can be confirmed.** Critic set: 2 of 6 directed pairs (the Delicate Arch frames, 43 of 55 cells agreeing). Sealed set: 2 of 2 (stadium crowd from one balcony). A zoom from one standpoint is a true homography, so geometry cannot tell it from a crop. Photos from a different standpoint, or minutes apart, were all rejected (20 of 20 directed pairs on the two held-out sets).
- **Low-texture images (smoke, sky, dust, aurora, night) often miss** after crops, screenshots, stickers and re-upload chains: the fire whirl misses 10 of 18 positives on the critic set, the dust storm 12 of 22 on the sealed set. The low-texture route recovered 4 critic pairs; the rest stay safe misses.
- **Mirrored copies** are rejected: a flipped image needs a homography with a negative determinant, which the sanity check refuses. Matching them would mean also matching any symmetric pair.
- **Small insets and heavy crops** (a photo as a 240 px corner of a quote card, a quarter of a collage, a crop well under a fifth of the image) are usually "not confirmed".
- **Images that are mostly text** (screenshots of tweets, quote cards) are confirmed only as near duplicates of each other: text cells are excluded from the coarse keypoint check, and the near-duplicate rule needs every region to agree.
- **Video**: this package compares still images. Keyframes must be extracted upstream.
- The synthetic caption and screenshot transforms use whichever system fonts fontconfig finds. Without fonts the bars render without text, which makes the caption tests easier, not harder.

## Commands

```
npm ci
npm test               # 69 tests: hashes, decision rules, URL safety (stubbed resolver, no network), full corpus, determinism, symmetry
npm run eval           # in-sample confusion table; add -- --pairs for every pair; writes eval-results.json
npm run sealed:fetch   # download the sealed held-out corpus (needs ffmpeg for the video frames)
npm run sealed:eval    # sealed confusion table; report it, never tune on it
npm run transforms     # regenerate test-images/generated
npm run typecheck
npm run build          # optional: emit dist/ JS and .d.ts
npx tsx scripts/fetch-sources.ts   # re-download the in-sample originals from Commons
```
