# @headwater/matcher

Decides whether a candidate image is a copy of the viral image. Models propose candidates; this package checks them with deterministic local code. The same two files always produce the same evidence, whichever order they are passed in.

```ts
import { createMatcherPool } from "@headwater/matcher";

const pool = createMatcherPool(); // 2 worker threads, 10 s deadline per comparison
const evidence = await pool.verifyMatch(viralBytesOrUrl, candidateBytesOrUrl);
// A phone screenshot of a post against the original photo:
// {
//   method: "orb_ransac",
//   phash_distance: 22, dhash_distance: 20,
//   inliers: 298, inlier_ratio: 0.9551,
//   verified: true,
//   reason: "the same image, possibly edited, cropped or re-encoded, or a frame shot moments apart from the same spot: keypoint match, 298 RANSAC inliers of 312 matches (96%), consistent homography, aligned pixels agree in 60/61 cells"
// }
// The same text-post template around two different thumbnails (hashes 0/64 and 2/64 apart):
// {
//   method: "none", verified: false,
//   reason: "not confirmed as a copy: pHash 0/64, dHash 2/64; 2357 RANSAC inliers of 2367 matches (100%); hashes are close but aligned pixels differ in 8/123 fine cells (largest region 8 cells); ..."
// }
// A crop of the original pasted over 42% of another photo:
// {
//   method: "none", verified: false,
//   reason: "not confirmed as a copy: pHash 24/64, dHash 34/64; 739 RANSAC inliers of 745 matches (99%); the matching area covers too little of the photo: 38% and 40% of the two photos, need 45% of one. This happens when a crop is pasted into another photo, or when the photo's detail fills only part of its frame"
// }
// The same refusal also hits an unedited screenshot of a photo whose detail fills only part of its frame,
// such as a wave under a dark sky, so the reason names both causes.
```

## What "verified" means

`verified: true` means: **the same image, possibly edited, cropped or re-encoded, or a frame shot moments apart from the same spot.** It never means "the same file", and it does not mean "unedited". Every verified `reason` starts with that sentence (`VERIFIED_MEANING`), so the receipt can show it as is.

- **Edited copies verify.** A composite verifies against its background photo when most of the background is still there, an original with a photo element pasted over part of it verifies against the original, and a text post with one line changed verifies on hashes. Finding the unedited earlier version is the useful result for provenance, but the receipt must not call the two identical. Show both images side by side.
- **Frames from the same spot verify.** The evidence cannot tell a re-upload from a second frame taken by the same camera a few seconds later, or a zoomed shot of a distant scene from the same standpoint. A fixed camera (traffic cam, webcam, CCTV) can produce frames hours apart that look this alike (see "Limits").

`verified: false` means "not confirmed", not "different". A low-texture photo that was cropped or screenshotted is often a miss. That is the safe direction: a false "earlier copy" is the worst failure the product can have.

## API

| Export | What it does |
| --- | --- |
| `createMatcherPool({ size?, deadlineMs? }) => MatcherPool` | **What a server must use.** Worker threads (default 2), each loading OpenCV.js once. `pool.verifyMatch(viral, candidate, opts?)` and `pool.verifyMatchDetailed(...)` have the same contract as the functions below; `opts` adds `deadlineMs` and an `AbortSignal`. `pool.close()` stops the workers. |
| `MatchTimeoutError` | A comparison passed its deadline (default 10 s, timed on the calling thread) or was aborted. The worker is terminated and replaced. It extends `ImageInputError`: report "could not check". |
| `verifyMatch(viral, candidate, opts?) => Promise<MatchEvidence>` | The same decision in the calling thread, for tests and scripts. Inputs are `Buffer`, `Uint8Array`, a URL string or a `URL`. A runaway OpenCV.js call here blocks the event loop, so a timer in the caller cannot stop it. |
| `verifyMatchDetailed(...) => Promise<MatchDetails>` | The same decision plus hashes (hex), keypoint evidence in both directions, the fine pixel checks, timings and `config_version`. |
| `prepareImage(bytes)` and `comparePrepared(viral, candidate)` | Decode the viral image once and compare it with many candidates, in the calling thread. The pool does the same per worker: it keeps the last 8 decoded images, keyed by content. |
| `MATCH_CONFIG` | Every threshold, in one object (`src/config.ts`). |
| `VERIFIED_MEANING` | The sentence above. |
| `ImageInputError` | Thrown for every input that could not be checked: invalid URL, refused host, DNS, connect, TLS or HTTP failure, timeout, oversize, undecodable bytes, a worker that failed or timed out. The original error is in `cause` where there is one. Treat it as "could not check", never as "not a copy". |

`MatchEvidence` is `{ method, phash_distance, dhash_distance, inliers, inlier_ratio, verified, reason }`. `method` is `perceptual_hash` or `orb_ransac` when verified and `none` when not. `inliers` and `inlier_ratio` come from the weaker of the two directions.

### URL inputs

- `http` and `https` only; at most 3 redirects; one 8 s timeout covering DNS, every hop and the body; a 10 MB cap (the declared length first, then the streamed byte count). A lookup that never answers fails at the timeout, but the system `getaddrinfo` call cannot be cancelled and keeps one libuv thread (shared with sharp) until it returns.
- Each hop resolves its hostname once and is refused if **any** resolved address is not public unicast. IPv6 is allowlisted to global unicast `2000::/3` minus `2001::/23`, `2001:db8::/32`, `2002::/16` and `3fff::/20`. That refuses `::`, `::1`, IPv4-mapped `::ffff:0:0/96`, NAT64 `64:ff9b::/96`, ULA, link-local and multicast. Refused IPv4 ranges: `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4` and `240/4`. Decimal and hex IPv4 forms are normalised by the URL parser first.
- The connection goes to the address that was checked (a pinned `lookup` on `node:http`/`node:https`; TLS still verifies the hostname), so a second DNS answer cannot swap in a private address. Redirect targets go through the same check.
- `opts` overrides `maxBytes` and `timeoutMs`. The stub resolver and the address exemption the tests use sit behind a symbol the package does not export, so a route that forwards request fields cannot reach them.
- With the pool, URLs are fetched on the calling thread and only the bytes go to a worker.

## Algorithm

1. **Decode and normalise** (sharp/libvips): JPEG, PNG, WebP, GIF (first frame), AVIF and so on; EXIF orientation applied; alpha flattened onto white; a 40 MP decode cap; converted to grey.
2. **Perceptual hashes** (`src/hash.ts`): pHash (32×32 grey, 2-D DCT-II, the low 8×8 block against the median of its 63 AC coefficients, DC bit always 0) and dHash (9×8 grey, "right neighbour is brighter"), compared by Hamming distance. **Hashes are only a prefilter.**
3. **Keypoints** (OpenCV.js 5.0, WASM) on a grey copy with a long side of at most 800 px, computed once per image: ORB detects up to 8000 keypoints, and the strongest 3500 are kept with an equal share per cell of an 8×8 grid, so bold text in a screenshot cannot take the whole budget. Matching is brute-force Hamming 2-NN with Lowe's ratio test at 0.75.
4. **RANSAC homography** (`cv.findHomography`, 5 px reprojection, 2000 iterations, 0.995 confidence). It must look like a copy: no mirroring, isotropic scale between 0.1 and 10, anisotropy ≤ 3, mild perspective, and a convex projected outline.
5. **Photometric check over photo cells only.** Each image is cut into 16 px blocks; a block is photo when it is not flat (rendered UI and text backgrounds sit within one grey level) **and neither are its eight neighbours**, so blocks that straddle a photo's frame, and the image's outer ring, never count. Cells are square tiles of whole blocks, sized so the region that is photo on both sides holds about 64 of them. A cell is scored only when every block in it is photo in the viral image and every sample, warped through the homography, lands on photo blocks of the candidate. Both images are area-averaged to the same density (about 12 samples across a cell, never finer than the coarser image) and each cell is scored by normalised cross-correlation (agrees at NCC ≥ 0.6). This tells "same photo in two apps' chrome" (a copy) apart from "same chrome around two photos" (not a copy): the chrome and the frame edge never vote.
6. **Fine pixel check** (`fineAgreement`): both images brought to the same pixel density (never finer than the coarser image, viral long side at most 320 px) and lightly blurred. The candidate is warped onto the viral image and scored in 16 px cells, **text and UI included**. A cell disagrees at NCC < 0.5, or when it is textured on one side and flat on the other. The result is the disagreeing count and the largest connected group of disagreeing cells.
7. **Decision**, made in each direction:
   - **Near duplicate** (`perceptual_hash`): pHash ≤ 10 and dHash ≤ 10, **and** the fine check passes under the better of two alignments (corner-to-corner scaling, or the RANSAC homography): no disagreeing group larger than 2 cells and at most 3% of cells disagreeing. A shared template around a different photo fails here and falls through to the keypoint rules.
   - **Keypoint match** (`orb_ransac`): inliers ≥ 25, ratio ≥ 0.4, the inliers' bounding box covers ≥ 5% of both images, a sane homography, ≥ 6 coarse photo cells compared and ≥ 55% of them agreeing.
   - **Low-texture keypoint match** (`orb_ransac`), for smoke, sky and night shots where inliers sit on the little texture there is: inliers ≥ 50, ratio ≥ 0.8, a sane homography, spread ≥ 1%, and the fine check over the overlap with ≥ 10 cells, ≤ 5% disagreeing and no disagreeing group larger than 2 cells.
8. **Symmetry**: the pair is judged with each image as the viral one, and it is verified only when **both** directions pass. Swapping the arguments gives the same verdict, method, distances, inliers and inlier ratio, and the two directions' keypoint evidence trade places (tested on every in-sample pair). The `reason` text may describe the other direction.
9. **Composite rule**: when both directions pass on the keypoint rule, the inliers' bounding box must also cover at least 45% of one image's photo region (the bounding box of its photo blocks). A crop of one photo pasted into another agrees wherever the two overlap, but the overlap is a minority of both photos; a copy, a crop, a screenshot, a sticker or an inset is most of at least one of them.

Every number above lives in `src/config.ts` with the measurement behind it. If you change one, bump `MATCH_CONFIG.version` (now `matcher/v4`), re-run `npm run eval`, and report the held-out sets again without tuning on them.

## Measured results

Measured on macOS arm64 (Node 24.5.0, sharp 0.35.6, libvips 8.18.8, OpenCV.js 5.0.0-release.1); `npm run eval` and `npm run sealed:eval` print the platform with every table. Results move by a pair or two across decoders and CPUs (see the sealed set below), so the numbers for the deployed function should be re-taken on Linux x64.

`matcher/v4` raises the kept keypoints from 2500 to 3500 and nothing else. The full suite (corpus, composites and all three chrome layouts, in-sample) passes on macOS and on Linux x64 (Debian, Node 24). Independent sets 1 and 2 were re-run once under v4 by the critic, not tuned on (`critique/matcher-ci-verdict.md`); the rows below show v4 with the v3 numbers beside them. The sealed set was not re-run under v4.

**Cost.** v4 compares cost about 65 to 70% more CPU than v3. The critic measured one thread, warm, median per pair (decode, prepare and a two-way compare): macOS arm64 v3 198 to 223 ms, v4 about 205 to 365 ms; Linux arm64 in Docker at 1 CPU, v3 208 to 229 ms, v4 about 220 to 399 ms (+65 to 68% on both, measured twice). Peak memory is flat at about 255 MB per process (252 to 269 MB). With 8 workers on the Mac the eval's keypoint-stage median went from 290 to 493 ms.

Thresholds are picked on the in-sample corpora only. Two held-out sets were built independently, with their own generators, photos and scripts (not in the repo). Independent set 1 is used to diagnose; its chrome sweep, independent set 2 and the sealed set are only ever run to report a number. Pairs are unordered for the independent sets and directed (each argument order once) elsewhere; v3 is symmetric, so both orders always agree.

| Corpus | Pairs | TP | FN | TN | FP | FP outside the same-standpoint class |
| --- | --- | --- | --- | --- | --- | --- |
| In-sample (tuning) | 327 directed | 167 | 0 | 160 | 0 | 0 |
| In-sample identical chrome (tuning) | 1080 directed | 216 | 0 | 864 | 0 | 0 |
| In-sample composites, stickers, meme text (tuning) | 48 directed | 28 | 0 | 20 | 0 | 0 |
| Independent set 1 (diagnosis), v4, critic-run once, not tuned on | 232 unordered | 73 | 8 | 140 | 0 | 0 |
| Independent set 1, v3 | 232 unordered | 72 | 9 | 139 | 1 | 0 |
| Independent set 1, identical-chrome sweep, v4, critic-run once, not tuned on | 540 unordered | . | . | 540 | 0 | 0 |
| Independent set 2, v4, critic-run once, not tuned on | 1565 unordered | 193 | 89 | 1243 | 0 | 0 |
| Independent set 2, v3 | 1565 unordered | 179 | 103 | 1243 | 0 | 0 |
| Sealed held-out set (v3, not re-run under v4) | 337 directed | 192 | 6 | 132 | 7 | 0 |

The same corpora under v2 (same machine): identical chrome TP 190, FN 26, TN 672, **FP 192**; set 1 TP 76, FN 5, TN 137, FP 3; set 1 chrome sweep **75 of 540 FP**; set 2 TP 189, FN 93, TN 984, **FP 259**; sealed TP 184, FN 14, TN 130, FP 9.

What changed and why, in order:

1. **Photo-only cells.** v2 confirmed two different posts in identical app chrome (13.9% of set 1's chrome sweep) because coarse cells straddling the photo frame were scored as photo and the shared border made them agree. v3 scores only cells with no UI, text, frame edge or image border in them on either side.
2. **Composite rule.** With finer, photo-only cells, a crop of one photo pasted into another agreed wherever the two overlapped. This showed up on set 1 (2 of 6 composites against the source of the pasted crop verified, after v2 had rejected all 6). The 45% rule and its threshold were set on new in-sample composites (`scripts/composites.ts`, a different design from set 1's) and then frozen; set 1 was re-run once after that.
3. Set 1's chrome sweep was run once when the photo-only cells were frozen (0 of 540) and once more after the composite rule, which can only reject more (0 of 540). The sealed set was run at the same two points: TP 192, FN 6, TN 130, FP 9 before the composite rule, and the numbers in the table after it.
4. Set 2 was built after v3 was frozen, on chrome layouts, fonts, photos and composite constructions v3 had never seen, and run once. With the composite rule switched off (`minPhotoSpread` 0) the same set gives TP 201, FN 81, TN 1240, FP 3.

**Remaining false positives are all the same-standpoint class**: on the sealed set, the 7 waterfall tripod frames 0.5 to 10 s apart (hash route); on set 1, two handheld frames from nearly the same spot (CSD Berlin 03 and 04). Set 2 has none in 1,243 negatives, including identical chrome on a textured wallpaper. The two stadium shots from one balcony that v2 confirmed are now rejected by the composite rule. None of this means the matcher has no other false positives; it means none were found on these sets.

**What v3 loses.** The composite rule also refuses unedited screenshots of photos whose detail sits in under about 45% of the frame (a wave under a dark sky, a lone subject on sky or sea). On independent set 2 it refused 26 of 282 true copies under v4 (v3: 22), 15 of them one storm photo, while blocking 3 of 30 composite false positives that the rule-free version confirmed. The cause: a photo's region counts its textured but featureless sky, sea or backdrop, so the matched detail spans less than 45% of it. This is a common shape for viral disaster images. Trading those misses for no false "earlier copy" results is deliberate: a miss reads "no earlier copy found", which is honest. The tea cup on white in set 1 is the same mechanism (8 of its 9 misses there; the matched cup spans 12 to 29% of its photo region after a crop), 4 recall pairs fewer than v2 on that set. Using the bounding box of the photo's keypoints instead of its photo blocks would recover the cup (a diagnosis on set 1, not a measurement), but it also raised set 1's 25%-scaled composite to 0.46 and verified it, so it was not adopted. Measuring the matched share of each image's own keypoints, tuned on new in-sample sky-heavy and product-shot screenshots, is the way to revisit this.

**Small photos inside screenshots mostly miss.** This predates v3 (v2 shows it too). On set 2 under v4, a 220 px link-card thumbnail misses 22 of 22 (v3: 22); a 520×390 photo bubble in an 828×1792 chat screenshot misses 18 of 33 (v3: 25); a 520 px photo in a 1440 px desktop article misses 11 of 22 (v3: 15); and the same photo in two different apps' chrome misses 16 of 30 (v3: 20). 51 of the set's 89 misses (v3: 64 of 103) fail "inliers cover at least 5% of the image", which is measured against the whole screenshot. Forwarded chat screenshots are a main way such images travel, so this is the largest recall gap.

### In-sample corpus (`npm run eval`)

Each of 13 transforms is applied to 6 base photos and compared in both directions with its original. Added to those: cross-app screenshot pairs, three real copies found on Commons, a text-only post re-uploaded, same-scene hard negatives, every unrelated pair of originals, each transform against a different photo, and the adversarial pairs: two different photos in identical app chrome, under an identical caption, or as the thumbnail of an identical text post. Corpus and licences: `test-images/SOURCES.md`.

```
category                                n  TP  FN  TN  FP  decided by
+ recompress-q20 (both directions)     12  12   0   0   0  perceptual_hash
+ resize-50                            12  12   0   0   0  perceptual_hash, orb_ransac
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
- shared text-post template, other thumbnail  6  0  0  6   0  -
- shared UI chrome                     12   0   0  12   0  -
- shared caption text                  12   0   0  12   0  -

327 pairs, 0 wrong. Weakest positive (weaker direction): 0.786 of photo cells agree; strongest negative 0.071.
```

### Identical-chrome corpus (`scripts/chrome.ts`, in `npm run eval`)

One made-up account's posts, screenshotted in the same app: a microblog thread, a full-bleed photo feed and a forum card, each in a light and a dark theme, with photo heights from 260 to 880 px in a 750×1334 screenshot and the photo's top edge moved by one to three lines of text. Half the configurations give every post the same text. Each configuration pairs every two of 9 photos (including the 3 same-scene pairs) as negatives, and each screenshot against its original as a positive.

```
category                                     n  TP  FN  TN  FP
+ thread light/dark screenshot vs original  90  90   0   .   .
+ photo-feed light/dark                     72  72   0   .   .
+ forum light/dark                          54  54   0   .   .
- identical thread chrome, other photo     330   .   . 330   0
- identical thread chrome, same scene       30   .   .  30   0
- identical photo-feed chrome, other photo 264   .   . 264   0
- identical photo-feed chrome, same scene   24   .   .  24   0
- identical forum chrome, other photo      198   .   . 198   0
- identical forum chrome, same scene        18   .   .  18   0

1080 pairs, 0 wrong. Weakest positive 0.667 of photo cells agree; strongest negative 0.143.
```

### Composites, stickers and meme text (`scripts/composites.ts`, in `npm run eval`)

A crop of one photo (12, 25 or 40% of it) pasted over 15 to 42% of another, plain or as a bordered picture-in-picture; the whole photo inset at 30% of another; a flat sticker with text over 8, 20 or 30% of a photo; and meme lettering over a photo.

```
category                                         n  TP  FN  TN  FP
- composite vs the source of its pasted crop    20   .   .  20   0
+ whole photo inset in another photo             4   4   0   .   .
+ sticker over 8 / 20 / 30% of the photo        18  18   0   .   .
+ meme text over the photo                       6   6   0   .   .
  composite vs its background photo (edited copy, not counted): verified 8 of 24

Photo-region spread: composites stopped by the rule 0.403 at most; weakest copy 0.731 (0.467 in the chrome corpus, 0.644 in the main corpus).
```

### Independent held-out set 1 (not in the repo)

16 public-domain and CC0 Commons files (bison, a protest crowd, a tornado traffic-cam still and an aerial view, tornado damage, 4 frames of a Berlin crowd sequence, a ranger photo, a tea cup on white and Commons' own crop of it, a mug, a sneaker), 8 transforms and 47 adversarial images, built and run with their author's own scripts.

```
category                                                 n  TP FN TN FP
+ crop70 (centre 70%, q70)                              10   9  1  .  .
+ phone-light (phone post chrome, photo inside)         10   8  2  .  .
+ lowres-400-q35                                        10  10  0  .  .
+ meme-bar (white caption bar above)                    10   9  1  .  .
+ crop-ar-bright (16:9 or 9:16 crop, +12%)              10   9  1  .  .
+ rotate4 (borders cropped)                             10   9  1  .  .
+ chain-dark-crop-q50                                   10   9  1  .  .
+ grade-vignette-grain                                  10   9  1  .  .
+ real crop on Commons (tea cup)                         1   0  1  .  .
- transform vs other photo                              80   .  . 80  0
- different photos, same subject                         4   .  .  4  0
- handheld sequence, CSD Berlin 02-05                    6   .  .  5  1
ADV1 meme templates, other photo + other text            8   .  .  8  0
ADV2 product shots on identical white canvas            28   .  . 28  0
ADV3 identical app chrome, other photo + other text      6   .  .  6  0
ADV3 identical app chrome, text-only, other text         2   .  .  2  0
ADV4 composite vs source of the pasted element           6   .  .  6  0
TOTAL                                                  232  72  9 139  1
```

Not counted: a composite verifies against its background photo in 5 of 6 cases, an original with a foreign element pasted over 12 to 30% of it in 3 of 3, the same photo in the same meme bar with other text in 1 of 1, and the text post with its last line edited in 1 of 1. Set 1's identical-chrome sweep (one account's chrome, 10 photos, light and dark, photo heights 300, 420 and 560 px, same and different text): **0 of 540** verified.

### Independent held-out set 2 (not in the repo, never tuned on)

14 public-domain and CC0 Commons files (a storm-surge lifeguard stand and a second frame from the same series, a 1975 storm-surge wave, aerial and ground views of a train derailment, a container ship, harbour cranes, an iceberg at dusk, a hailstone, a packed metro platform, a night market, a tape measure on white). Five chrome layouts unlike the in-sample ones, in other fonts and sizes: a 1440×900 desktop news article (light and dark), a 1080×1080 brand card, an 828×1792 chat screenshot on a flat or a textured doodle wallpaper, a 1080×1920 story on a gradient, and a 750×1000 link card with a 220 px thumbnail, each with other text and with the same text. Composites unlike the in-sample ones: a rotated ellipse cutout, a sky or strip replacement, two separate patches, a 45% half splice, and a before/after diptych.

```
category                                                n    TP  FN   TN  FP   (v2 FP)
+ L1 news desktop, screenshot vs original              77    56  21    .   .
+ L2 brand card                                         66    60   6    .   .
+ L3 chat, doodle wallpaper                             33     9  24    .   .
+ L3 chat, flat wallpaper                               22    14   8    .   .
+ L4 gradient story                                     22    21   1    .   .
+ L5 link card, 220 px thumb                            22     0  22    .   .
+ same photo in two different chromes                   30    10  20    .   .
+ diptych vs either photo                               10     9   1    .   .
- L1 identical chrome, other photo (+ same text)       385     .   .  385   0   (75)
- L2 identical chrome, other photo (+ same text)       330     .   .  330   0    (2)
- L3 identical chrome, doodle wallpaper (+ same text)  165     .   .  165   0   (73)
- L3 identical chrome, flat wallpaper                  110     .   .  110   0   (44)
- L4 identical chrome, other photo                     110     .   .  110   0    (1)
- L5 identical chrome, other photo (+ same text)       110     .   .  110   0   (64)
- composite vs source of the pasted part                30     .   .   30   0    (0)
- same event, other frame (plain photos)                 3     .   .    3   0    (0)
TOTAL                                                 1565   179 103 1243   0  (259)
```

Not counted: a composite verifies against its background photo in 7 of 15 ellipse cases, 7 of 10 strip cases and 3 of 5 two-patch cases; the 45% splice verifies against its 55% background in 3 of 5 and against its 45% source in 0 of 5. On the doodle wallpaper a 620×760 chat photo misses 6 of 11 against 1 of 11 on the flat one, because the per-cell keypoint budget lands on the doodles.

### Sealed held-out set (`npm run sealed:fetch`, `npm run sealed:eval`)

13 public-domain and CC0 Commons photos (lava at night, a dust storm, earthquake rubble, fireworks, a flooded street, a stadium crowd, snow, an underwater shark) and frames from two NPS tripod videos (a waterfall, a creek pour-off). The images are fetched by script into `test-images/sealed/` and are not committed; the list is `scripts/sealed/corpus.ts`. Transforms differ from the other sets: a dark-theme post screenshot, a 9:16 story with a sticker over the photo, a 320 px q60 thumbnail, greyscale WebP q30, a left-half crop, a 4:5 crop, sharpen plus contrast, a news lower-third and logo over the photo, a 5% shear, a three-step re-upload chain, and a branded news frame. Negatives add same-event photos, fixed-camera frames 0.5 to 10 s apart, and quote cards, branded frames and screenshot chrome around other photos. Two "stress" transforms are reported but not counted: the photo as one tile of a 2×2 collage, and as a 240 px inset on a quote card.

The photos re-download byte for byte. The video frames here are the build box's; frames cut on this Mac with Homebrew ffmpeg 9.1 match them at pHash 0 to 2 with a mean difference of about one grey level, and the evaluated files were kept as they were.

```
category                                 n  TP  FN  TN  FP  verified by
+ dark-screenshot                       18  18   0   .   .  orb_ransac
+ story-sticker                         18  16   2   .   .  orb_ransac
+ thumb-320-q60                         18  18   0   .   .  orb_ransac
+ grey-webp-q30                         18  18   0   .   .  perceptual_hash
+ crop-left-half                        18  16   2   .   .  orb_ransac
+ crop-4x5                              18  18   0   .   .  orb_ransac
+ sharpen-contrast                      18  18   0   .   .  perceptual_hash,orb_ransac
+ news-lower-third                      18  16   2   .   .  orb_ransac
+ shear-5                               18  18   0   .   .  perceptual_hash,orb_ransac
+ chain-3-reuploads                     18  18   0   .   .  orb_ransac
+ branded-frame                         18  18   0   .   .  orb_ransac
+ collage-2x2 (stress)                  18  10   8   .   .  orb_ransac
+ quote-card (stress)                   18   0  18   .   .
- transform vs other photo             108   .   . 108   0
- same event, other photo                8   .   .   8   0
- fixed camera, 0.5 s apart              4   .   .   2   2  perceptual_hash
- fixed camera, 1 s apart                2   .   .   2   0
- fixed camera, 2 s apart                4   .   .   2   2  perceptual_hash
- fixed camera, 10 s apart               2   .   .   0   2  perceptual_hash
- fixed camera frame, re-uploaded        2   .   .   1   1  perceptual_hash
- same quote-card, other photo           3   .   .   3   0
- same branded-frame, other photo        3   .   .   3   0
- same dark-screenshot, other photo      3   .   .   3   0

TOTAL (core) TP 192 FN 6 TN 132 FP 7
```

All 6 misses are the dust-storm photo. The collage stress case fell from 16 to 10 of 18 with the composite rule. There the photo is cropped to a square and fills a quarter of the collage, so the match is a minority of the collage and, when the photo's texture is uneven, its inliers span under 45% of the photo as well.

### Determinism and symmetry

`npm test` runs the whole in-sample corpus three times: once, again to require identical evidence (every field except timings), and with the arguments swapped to require the same verdict, method, inliers and inlier ratio, with the forward keypoint evidence equal to the reverse evidence of the swapped run. It also runs keypoint matching with `cv.setRNGSeed` at 1, 0x5eed and 987654321 and requires identical results; OpenCV's RANSAC builds its own RNG from a constant seed. ORB, brute-force matching, the hashes and the pixel checks have no randomness, keypoint ties are broken by position, and nothing inside one comparison is parallelised. `test/pool.test.ts` checks that a comparison through the worker pool gives the same evidence as the in-process call.

## Running in the web route (Vercel)

**Call the matcher through `createMatcherPool()`, never `verifyMatch` on the request thread.** A rare OpenCV.js call has been seen to run for 13 to 137 s of CPU (4 of 9 full in-sample passes on the Linux build box under v2, a different pair each time, identical evidence when it finished). A synchronous WASM loop blocks the event loop, so a timer in the caller cannot even fire, and on Vercel one such call would outlive the function and lose the whole trace. The pool runs each comparison in a worker thread with a deadline measured on the calling thread; when it passes, the worker is terminated and replaced and the call rejects with `MatchTimeoutError` ("could not check"). `test/pool.test.ts` busy-loops a worker through a test-only hook and checks that the call rejects and the thread has exited within the deadline plus 100 ms, that the next comparisons succeed, and that an abort does the same. No long call was seen on this Mac in four full eval runs (about 5,700 comparisons; the slowest keypoint stage was 1.9 s with 8 workers sharing the CPU).

Create one pool per server instance, at module scope. Keep the trace's total budget under the function's `maxDuration` with a margin: with 2 workers, 20 candidates queue up to 10 deep, so a per-comparison deadline of 10 s is not a per-trace bound; pass `signal` to drop queued work when the trace runs out of time.

Measured under v2/v3 (not v4; v4 is about 1.65x slower per compare) on macOS arm64 (M-series, Node 24.5.0), 42 in-sample pairs; not yet re-measured on Linux x64:

| | |
| --- | --- |
| First `pool.verifyMatch` (worker start, OpenCV.js load, decode, compare) | 560 ms |
| `pool.verifyMatch`, one at a time (bytes in; decode and both directions in the worker; the original's decode cached after the first pair of each base) | median 175 ms, p95 207 ms, max 215 ms |
| 42 comparisons at once through 2 workers | 4.0 s wall, about 95 ms per pair |
| In-process `comparePrepared` (decode excluded, both directions) | median 198 ms, p95 234 ms |
| Resident memory of the whole process, pool of 2 | 482 MB after the first call; 570 to 630 MB over 715 comparisons, no upward trend |

The v2 build-box numbers (Linux x64, load 3 to 8): `verifyMatch` CPU median 404 ms, p95 502 ms; OpenCV.js init 231 to 356 ms; about 190 MB per warm instance. Size the pool to memory: 2 workers at 1024 MB.

### What `web/` must include

Checked with Next.js 16.5 (Turbopack) and the `web/` app from `main`: `next build` with `output: "standalone"`, then `node .next/standalone/web/server.js` and a route that runs two comparisons through the pool. Not yet checked on a real Vercel deployment.

1. Depend on the package by path and import the built JavaScript:
   - `web/package.json`: `"@headwater/matcher": "file:../matcher"`
   - in the route: `import { createMatcherPool } from "@headwater/matcher/dist";`
2. Build the matcher before `next build`, for example a `prebuild` script: `npm ci --prefix ../matcher && npm run build --prefix ../matcher`. The linked package's own `node_modules` (sharp, OpenCV.js) are not installed by `web/`'s `npm ci`.
3. In `next.config.ts`:

   ```ts
   outputFileTracingRoot: path.join(import.meta.dirname, ".."),
   outputFileTracingIncludes: {
     "/api/trace": [
       "../matcher/package.json",
       "../matcher/dist/*.js",
       "../matcher/node_modules/@techstark/opencv-js/dist/opencv.js",
     ],
   },
   ```

   Why each line: Turbopack bundles the linked package into the route (listing it in `serverExternalPackages` changed nothing for a `file:` link) and rewrites the pool's `import.meta.url` to the original `../matcher/dist/pool.js`, which is the file each worker thread loads. The file tracer does not follow that, so `dist/*.js` and `package.json` (for `"type": "module"`) must be listed, and so must `opencv.js`, which is loaded through `createRequire`. sharp and its libvips binary are traced on their own.
4. Without the includes the deployed route does not crash: each worker fails to start ("Cannot find module .../matcher/dist/pool.js"), the pool gives up after 3 failed starts, and every comparison rejects with `ImageInputError`, so every candidate reads "could not check". Check the function's file list after the first deploy.
5. Use the Node.js runtime (not Edge) and at least 1024 MB of memory for a pool of 2. The standalone server used 450 to 500 MB in this check.

OpenCV.js is the single-file build: the WASM is embedded in `opencv.js`, so no `.wasm` file has to be served. sharp ships prebuilt `linux-x64` glibc binaries, which match Vercel's Node runtime.

## Limits

- **Edited copies are confirmed, and the wording says so.** On independent set 1 a composite verified against its background photo in 5 of 6 cases (with up to 35% of the frame foreign), an original with a foreign element pasted over 12 to 30% of it in 3 of 3, and a text post whose last line changed from "More soon." to "40 missing." on the near-duplicate route, every fine cell agreeing: at 320 px a phone text line is about 7 px tall, so **a one-line text edit in a screenshot is not detected**. In-sample, 8 of 24 composites verified against their background. Edits covering up to about a third of the frame are not detected either.
- **A crop pasted into another photo** is refused when the match spans less than 45% of both photos' photo regions (20 of 20 in-sample, 6 of 6 on independent set 1, 30 of 30 on set 2). The largest spread among set 2's stopped composites was 0.44, just under the threshold, so a larger pasted crop is confirmed as an edited copy.
- **Photos whose detail sits in under about 45% of the frame** (a wave under a dark sky, a lone subject on sky or sea, an object on a white backdrop) are refused by the same rule even as unedited screenshots: 26 of 282 true copies on independent set 2 under v4 (v3: 22), 15 of them one storm photo. The refusal reason names both causes. These are safe misses.
- **Small photos inside screenshots mostly miss**: a 220 px link-card thumbnail 22 of 22, a 520×390 chat photo in an 828×1792 screenshot 18 of 33, a 520 px photo in a 1440 px desktop article 11 of 22 (independent set 2, v4). The "inliers cover at least 5% of the image" rule is measured against the whole screenshot.
- **Frames shot moments apart from a fixed camera are confirmed.** Tripod frames 0.5 to 10 s apart verified on the sealed set (the waterfall clip; the creek clip, with more motion, was rejected) and, under v2, 6 of 6 tripod pairs on an earlier independent set. Such frames differ less than genuine re-uploads do, so no threshold separates them without losing real copies.
- **Fixed cameras over hours or days.** A traffic cam, webcam or CCTV view can produce frames hours or days apart that are as alike as a re-encode, in similar light and with little in the scene moving. They may be confirmed, which would wrongly call a new image an old one. Not measured yet: the golden set needs such a case, and the receipt should say "same camera view" for a hash-route match with no geometric change.
- **A zoomed or panned re-shot of a distant scene from the same standpoint, a minute or less later, can be confirmed** (independent set 1: the CSD Berlin handheld frames 03 and 04). A zoom from one standpoint is a true homography, so geometry cannot tell it from a crop. The two stadium shots from one balcony on the sealed set are now rejected by the composite rule.
- **Two different crops of one photo** that overlap without either being mostly inside the other can be refused by the composite rule.
- **Low-texture images** (smoke, sky, dust, night) often miss after crops, screenshots, stickers and re-upload chains: the dust storm misses 6 of 22 on the sealed set. These are safe misses.
- **Mirrored copies** are rejected: a flipped image needs a homography with a negative determinant, which the sanity check refuses. Matching them would mean also matching any symmetric pair.
- **Small insets and heavy crops** (a photo as a 240 px corner of a quote card, a quarter of a collage, a crop well under a fifth of the image) are usually "not confirmed".
- **Images that are mostly text** (screenshots of tweets, quote cards) are confirmed only as near duplicates of each other: text cells are excluded from the keypoint route's photometric check, and the near-duplicate rule needs every region to agree.
- **Video**: this package compares still images. Keyframes must be extracted upstream.
- The synthetic caption and screenshot transforms use whichever system fonts fontconfig finds. Without fonts the bars render without text, which makes the caption tests easier, not harder.

## Commands

```
npm ci
npm test               # 88 tests: hashes, decision rules, URL safety (stubbed resolver, no network), the worker pool and its deadline,
                       # full corpus, determinism, symmetry, identical chrome, composites (about 3.5 min)
npm run test:unit      # the 72 fast tests only, no image corpora (about 5 s; for CI)
npm run eval           # in-sample tables on a worker pool; add -- --pairs for every pair; writes eval-results.json
npm run sealed:fetch   # download the sealed held-out corpus (needs ffmpeg; the videos are downloaded once and cut locally)
npm run sealed:eval    # sealed confusion table; report it, never tune on it
npm run transforms     # regenerate test-images/generated (transforms, identical chrome, composites)
npm run typecheck
npm run build          # emit dist/ JS and .d.ts (what web/ imports)
npx tsx scripts/fetch-sources.ts   # re-download the in-sample originals from Commons
```
