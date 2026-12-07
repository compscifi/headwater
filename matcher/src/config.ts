/**
 * Every threshold the matcher uses lives here. Changing any value changes
 * which candidates count as earlier copies, so bump `version` and re-run
 * `npm run eval` (the README records the table the values were picked from).
 */
export const MATCH_CONFIG = {
  version: "matcher/v1",

  input: {
    /** Download cap for URL inputs. */
    maxBytes: 10 * 1024 * 1024,
    /** Whole-download timeout for URL inputs. */
    fetchTimeoutMs: 8_000,
    maxRedirects: 3,
    /** Decompression-bomb guard passed to sharp. */
    maxInputPixels: 40_000_000,
    /** Transparent pixels are composited onto this before anything else. */
    flattenBackground: "#ffffff",
  },

  hash: {
    /** pHash: grayscale 32x32, 2-D DCT-II, low 8x8 block vs its median. */
    phashSize: 32,
    phashLowFreq: 8,
    /** dHash: grayscale 9x8, each bit is "right neighbour is brighter". */
    dhashWidth: 9,
    dhashHeight: 8,
    /**
     * Near-duplicate rule: BOTH distances at or below these (out of 64).
     * Measured: re-encodes, resizes, WebP and EXIF-rotated copies sit at
     * pHash 0 / dHash <= 2, a real restored copy at 4 / 3; the closest
     * negative is pHash 20 / dHash 19.
     */
    nearDuplicatePhash: 10,
    nearDuplicateDhash: 10,
  },

  orb: {
    /** Long side, in pixels, of the grayscale image ORB runs on. */
    workingMaxSide: 800,
    /** Keypoints ORB detects before bucketing. */
    detectFeatures: 8000,
    /** Keypoints kept (and described) per image after bucketing. */
    nFeatures: 2500,
    /** Bucketing grid: each of bucketGrid^2 cells gets an equal share of nFeatures first. */
    bucketGrid: 8,
    scaleFactor: 1.2,
    nLevels: 8,
    edgeThreshold: 31,
    patchSize: 31,
    fastThreshold: 20,
    /** Lowe ratio test on the two nearest Hamming neighbours. */
    ratioTest: 0.75,
  },

  ransac: {
    /**
     * cv.setRNGSeed value set before every match. OpenCV's RANSAC homography
     * also seeds its own sampler with a constant, so results do not depend on
     * this value (the tests check both).
     */
    seed: 0x5eed,
    /** Max reprojection error in working-image pixels. */
    reprojThresholdPx: 5,
    maxIters: 2000,
    confidence: 0.995,
  },

  photometric: {
    /** The viral image is split into gridCells x gridCells cells. */
    gridCells: 8,
    /** Both images are area-averaged to this long side first, so grain and fine texture do not count. */
    maxSide: 160,
    /** A cell is compared only if this share of it lands inside the candidate. */
    minCellCoverage: 0.9,
    /** Cells flatter than this grey-level std dev (in either image) are skipped. */
    minCellStd: 6,
    /** A cell agrees when its aligned pixels' normalised cross-correlation reaches this. */
    minCellNcc: 0.6,
    /**
     * Rendered-UI test. Measured share of 16 px blocks flagged: phone
     * screenshots 0.38 to 0.46 (their chrome), photos 0 to 0.10.
     */
    flatBlockPx: 16,
    /** A block counts as rendered UI when this share of its pixels sits within one grey level of one value. */
    flatBlockShare: 0.6,
    /** A cell is not scored when more than this share of its samples fall in UI blocks on either side. */
    maxGraphicShare: 0.5,
  },

  decision: {
    /** Minimum RANSAC inliers. Measured: unrelated and same-scene pairs reach 9, the weakest true copy 211. */
    minInliers: 25,
    /** Minimum inliers / ratio-test matches. Measured: true copies 0.92 or more. A loose guard. */
    minInlierRatio: 0.4,
    /**
     * Inliers must span this fraction of BOTH images' area (bounding box of
     * the inlier points). Measured: matches on a shared caption strip only
     * span 0.01 to 0.03, the weakest true copy 0.20.
     */
    minInlierSpread: 0.05,
    /**
     * Minimum share of compared photo cells whose aligned pixels agree.
     * Measured: shared app chrome or caption text over different photos
     * reaches 0.375, the weakest true copy 0.658.
     */
    minAgreement: 0.55,
    /** Minimum photo cells the photometric check could compare. Measured: true copies compare 11 or more. */
    minCellsCompared: 6,
    /** Homography sanity: isotropic scale sqrt(|det A|) within these bounds. */
    minScale: 0.1,
    maxScale: 10,
    /** Ratio of the affine part's singular values (shear or stretch). */
    maxAnisotropy: 3,
    /** Projective denominator at the viral image's corners must stay in this band. */
    minPerspectiveW: 0.5,
    maxPerspectiveW: 2,
  },
} as const;

export type MatchConfig = typeof MATCH_CONFIG;
