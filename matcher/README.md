# @headwater/matcher

Decides whether a candidate image is a copy of the viral image. Models propose candidates; this package checks them with deterministic local code. The same two files always produce the same evidence.

```ts
import { verifyMatch } from "@headwater/matcher";

const evidence = await verifyMatch(viralBytesOrUrl, candidateBytesOrUrl);
// {
//   method: "orb_ransac",
//   phash_distance: 38, dhash_distance: 32,
//   inliers: 433, inlier_ratio: 0.9622,
//   verified: true,
//   reason: "keypoint match: 433 RANSAC inliers of 450 matches (96%), consistent homography, aligned pixels agree in 48/56 cells"
// }
```

## API

| Export | What it does |
| --- | --- |
| `verifyMatch(viral, candidate, opts?) => Promise<MatchEvidence>` | The pipeline contract. Inputs are `Buffer`, `Uint8Array`, a URL string or a `URL`. |
| `verifyMatchDetailed(...) => Promise<MatchDetails>` | The same decision plus hashes (hex), keypoint counts, homography, inlier spread, photometric cell counts, timings and `config_version`. |
| `prepareImage(bytes)` and `comparePrepared(viral, candidate)` | Decode the viral image once and compare it with many candidates. |
| `MATCH_CONFIG` | Every threshold, in one object (`src/config.ts`). |
| `ImageInputError` | Thrown for unfetchable, oversized, private-host or undecodable inputs. Treat it as "could not check", never as "not a copy". |

`MatchEvidence` is `{ method, phash_distance, dhash_distance, inliers, inlier_ratio, verified, reason }`. `method` is `perceptual_hash` or `orb_ransac` when verified and `none` when rejected; `reason` is a plain sentence that can be shown in the receipt.

URL inputs: `http`/`https` only, a 10 MB cap (the declared length is checked first, then the streamed byte count), an 8 s timeout covering redirects and body, at most 3 redirects with each hop re-checked, and loopback, private and link-local hosts refused. `opts` overrides `maxBytes` and `timeoutMs`; `allowPrivateHosts` exists for tests only.

## Algorithm

1. **Decode and normalise** (sharp/libvips): JPEG, PNG, WebP, GIF (first frame), AVIF and so on; EXIF orientation applied; alpha flattened onto white; a 40 MP decode cap; converted to grey.
2. **Perceptual hashes**: pHash (32×32 grey, 2-D DCT-II, the low 8×8 block against its median) and dHash (9×8 grey, "right neighbour is brighter"), 64 bits each, compared by Hamming distance. Implemented in `src/hash.ts`.
   - **Near-duplicate rule**: pHash ≤ 10 **and** dHash ≤ 10 means verified. This catches re-encodes, resizes, format changes and EXIF rotation.
3. **Keypoints** (OpenCV.js 5.0, WASM) on a grey copy with a long side of at most 800 px: ORB detects up to 8000 keypoints. The strongest 2500 are kept with an equal share per cell of an 8×8 grid, so bold text in a screenshot cannot take the whole budget. Descriptors are matched by brute-force Hamming 2-NN with Lowe's ratio test at 0.75.
4. **RANSAC homography** (`cv.findHomography`, 5 px reprojection, 2000 iterations, 0.995 confidence, seed set with `cv.setRNGSeed`). The homography must look like a copy: no mirroring, isotropic scale between 0.1 and 10, anisotropy ≤ 3, mild perspective, and a convex projected outline.
5. **Photometric check**: both images are area-averaged to 160 px and the candidate is warped onto the viral image through the homography. An 8×8 grid of cells is scored by normalised cross-correlation (a cell agrees at NCC ≥ 0.6). Cells are skipped when they are flat, fall mostly outside the overlap, or are mostly rendered UI on either side (16 px blocks where 60% of pixels sit within one grey level).
   - Why this step exists: "the same photo inside two apps' different chrome" and "the same chrome around two different photos" are geometric mirror images. Geometry alone passes both; only the photo cells tell them apart.
6. **Keypoint rule**: verified when inliers ≥ 25, inlier ratio ≥ 0.4, the inliers' bounding box covers ≥ 5% of both images, the homography is sane, ≥ 6 photo cells were compared, and ≥ 55% of them agree.

Every number above lives in `src/config.ts` with the measurement behind it. If you change one, bump `MATCH_CONFIG.version` and re-run `npm run eval`.

## Measured results

`npm run eval` runs 319 pairs. Each of 13 transforms is applied to 6 base photos and compared in both directions with its original. Added to those: cross-app screenshot pairs, three real copies found on Commons, same-scene hard negatives, every unrelated pair of originals, each transform against a different photo, and the adversarial pairs (two different photos in identical app chrome, or under an identical caption). Corpus and licences: `test-images/SOURCES.md`.

```
category                               n  TP  FN  TN  FP  pHash      dHash      inliers     decided by
+ recompress-q20 (both directions)    12  12   0   0   0  0          0..2       1666..1961  perceptual_hash
+ resize-50                           12  12   0   0   0  0          0..1        269..624   perceptual_hash
+ webp-q50                            12  12   0   0   0  0          0..2       1236..1525  perceptual_hash
+ exif-orientation                    12  12   0   0   0  0          0..1       2205..2341  perceptual_hash
+ crop-60                             12  12   0   0   0  24..32     20..33      406..648   orb_ransac
+ border-white                        12  12   0   0   0  14..24     18..21      866..1103  orb_ransac
+ letterbox-black                     12  12   0   0   0  14..28     13..32      235..1763  orb_ransac
+ caption-bar                         12  12   0   0   0  22..28     6..25       786..1436  orb_ransac
+ screenshot (dark app)               12  12   0   0   0  22..30     14..24      297..641   orb_ransac
+ screenshot-light (second app)       12  12   0   0   0  26..32     28..33      211..520   orb_ransac
+ rotate-3                            12  12   0   0   0  6..20      9..25      1325..1426  orb_ransac
+ png-alpha                           12  12   0   0   0  14..20     16..23      796..1109  orb_ransac
+ chain (crop, caption, 2x JPEG)      12  12   0   0   0  24..38     14..33      377..586   orb_ransac
+ screenshot vs other app's screenshot 6   6   0   0   0  20..30     23..34      330..462   orb_ransac
+ real copy on Commons                 3   3   0   0   0  4..26      3..26       800..1510  both
- same scene, different photo          3   0   0   3   0  30..32     27..34        4..7     -
- unrelated photos                    49   0   0  49   0  24..42     24..41        0..6     -
- transform vs other photo            78   0   0  78   0  22..42     24..41        0..9     -
- shared UI chrome                    12   0   0  12   0  16..30     14..28      103..836   -
- shared caption text                 12   0   0  12   0  24..34     24..37        6..732   -

319 pairs, 0 wrong.
```

Where the thresholds sit:

| Rule | Threshold | Closest negative | Weakest true copy |
| --- | --- | --- | --- |
| pHash and dHash (near duplicate) | ≤ 10 and ≤ 10 | 20 and 19 | 4 and 3 (the restored Eiffel copy) |
| RANSAC inliers | ≥ 25 | 9 (unrelated or same scene) | 211 |
| Inlier spread | ≥ 0.05 | 0.01 to 0.03 (shared caption strip) | 0.20 |
| Photo-cell agreement | ≥ 0.55 | 0.375 (shared chrome or caption) | 0.658 |

Shared chrome and captions reach 103 to 836 inliers, so the inlier count alone would pass them. The spread and photometric rules are what reject them.

The thresholds were chosen on this corpus. The golden set of real debunked examples is the held-out check.

### Determinism

`npm test` runs the whole corpus twice and requires identical evidence, every field except timings. It also runs keypoint matching with `cv.setRNGSeed` at 1, 0x5eed and 987654321 and requires identical results. They are identical because OpenCV's RANSAC point-set registrator (`ptsetreg.cpp` in the OpenCV source) builds its own RNG from a constant seed, so the global seed does not change the outcome. The seed is set anyway so any other random draw is pinned. ORB, brute-force matching and the hashes have no randomness. Keypoint ties are broken by position. Nothing is parallelised (single-threaded WASM).

## Running on Vercel

Measured on Linux x64, Node 24.22:

| | |
| --- | --- |
| Production install (`npm ci --omit=dev`) | 35 MB |
| Function file set traced with `@vercel/nft` | 101 files, 33.2 MB (libvips 18.9 MB, OpenCV.js 13.3 MB); the limit is 250 MB unzipped |
| Cold start: import, OpenCV.js init, first match | 0.61 to 0.85 s over 5 fresh processes (OpenCV.js init 240 to 353 ms), measured with host load average about 19 |
| One `verifyMatch`, both images decoded | CPU median 253 ms, p95 302 ms over 40 pairs |
| Resident memory after a match | about 200 MB |

OpenCV.js is the single-file build: the WASM is embedded in `opencv.js`, so no `.wasm` file has to be traced or served. sharp ships prebuilt `linux-x64` glibc binaries, which match Vercel's Node runtime. No install scripts are needed (`--ignore-scripts` works).

In a Next.js app:

```js
// next.config.mjs
export default {
  transpilePackages: ["@headwater/matcher"], // the package exports TypeScript source
  serverExternalPackages: ["sharp", "@techstark/opencv-js"], // keep the 13 MB opencv.js out of the bundle
};
```

Use the Node.js runtime, not Edge, and give the route at least 1024 MB of memory. A consumer that cannot transpile TypeScript can run `npm run build` and import `@headwater/matcher/dist`.

## Limits (by design)

- **Mirrored copies** are rejected: a flipped image needs a homography with a negative determinant, which the sanity check refuses. Matching them would mean also matching any symmetric pair.
- **Heavy re-crops**: a crop much smaller than about a fifth of the image may fall below the 25-inlier or 5% spread rule. That gives "no confirmed match", not a false one.
- **AI re-generations, re-photographs of a screen and the same scene shot again** are different images. The hard negatives (same flood, same protest, same market, minutes apart) are rejected, as they should be. A near-identical burst frame from a tripod could still align, and the receipt should not call that the same file.
- **Images that are mostly text** (screenshots of tweets, quote cards) cannot be confirmed by the keypoint rule, because text cells are excluded from the photometric check. Exact re-uploads still pass the hash rule.
- **Video**: this package compares still images. Keyframes must be extracted upstream.
- The synthetic caption and screenshot transforms use whichever system fonts fontconfig finds. Without fonts the bars render without text, which makes the caption tests easier, not harder.

## Commands

```
npm ci
npm test            # 25 tests: hashes, inputs (fetch caps, timeouts, host checks, EXIF, alpha), full corpus, determinism
npm run eval        # confusion table; add -- --pairs for every pair; writes eval-results.json
npm run transforms  # regenerate test-images/generated
npm run typecheck
npm run build       # optional: emit dist/ JS and .d.ts
npx tsx scripts/fetch-sources.ts   # re-download the originals from Commons
```
