/**
 * Every threshold the matcher uses lives here. Changing any value changes
 * which candidates count as earlier copies, so bump `version` and re-run
 * `npm run eval` (the README records the table the values were picked from).
 */
export const MATCH_CONFIG = {
  version: "matcher/v4",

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
    /** pHash: grayscale 32x32, 2-D DCT-II, low 8x8 block vs the median of its 63 AC coefficients (DC bit always 0). */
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
    /**
     * Keypoints kept (and described) per image after bucketing. 2500 in v3.
     * Raised to 3500 because the leftover budget goes to the strongest remaining
     * points, which in a screenshot are text, so the photo's share moved with the
     * font: the same thread screenshot of lighthouse.jpg rendered in DejaVu Sans
     * (Linux CI) kept 442 photo keypoints against 508 in Helvetica (macOS), and its
     * inliers spanned 42% of the photo region against the 45% minimum. At 3500 both
     * span 48 to 50%; at 5000, 54%.
     */
    nFeatures: 3500,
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
    /** Cells are square tiles of whole blocks, sized so the photo-on-both-sides region holds about this many. */
    targetCells: 64,
    /** Both images are area-averaged so a cell is about this many samples across, so grain and fine texture do not count. */
    cellSamples: 12,
    /** Cells flatter than this grey-level std dev (in either image) are skipped. */
    minCellStd: 6,
    /** A cell agrees when its aligned pixels' normalised cross-correlation reaches this. */
    minCellNcc: 0.6,
    /**
     * Rendered-UI test, on blocks of the working image. Measured share of
     * 16 px blocks flagged: phone screenshots 0.38 to 0.46 (their chrome),
     * photos 0 to 0.10. A block is photo only when it and its eight
     * neighbours are all unflagged.
     */
    flatBlockPx: 16,
    /** A block counts as rendered UI when this share of its pixels sits within one grey level of one value. */
    flatBlockShare: 0.6,
  },

  fine: {
    /** Long side of the viral image for the near-duplicate pixel check (lowered to match a coarser candidate). */
    maxSide: 320,
    /** Fixed cell size at that scale. */
    cellPx: 16,
    /** A cell is scored only if this share of it lands inside the candidate. */
    minCellCoverage: 0.9,
    /** A cell is scored when either side's grey-level std dev reaches this. */
    minCellStd: 6,
    /** A cell disagrees below this normalised cross-correlation. */
    minCellNcc: 0.5,
    /**
     * A hash hit counts only when no group of more than maxCluster adjacent
     * cells disagrees and at most this share of cells disagree. Measured:
     * re-encodes, resizes, WebP and EXIF copies 0 to 2 cells; one text-post
     * template around different thumbnails 7 to 8 cells.
     */
    maxCluster: 2,
    maxDisagreeingShare: 0.03,
  },

  /**
   * Second keypoint route for low-texture images (smoke, sky, night), where
   * inliers cluster on the little texture there is and fail the spread or
   * cell-count rules. It needs a strong geometric match and the fine pixel
   * check over the overlap, rendered text and UI included. Measured on the
   * tuning corpora: shared captions, app chrome and text-post templates
   * that reach this route show disagreeing regions of 7 to 233 cells; the
   * low-texture true copies 0 cells.
   */
  lowTexture: {
    minInliers: 50,
    minInlierRatio: 0.8,
    minInlierSpread: 0.01,
    minFineCells: 10,
    maxDisagreeingShare: 0.05,
    maxCluster: 2,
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
     * Measured (matcher/v3, photo-only cells): different photos under a
     * shared caption, app chrome or identical post chrome reach 0.143, the
     * weakest true copy 0.667.
     */
    minAgreement: 0.55,
    /** Minimum photo cells the photometric check could compare. Measured: true copies compare 9 or more. */
    minCellsCompared: 6,
    /**
     * When both directions pass on keypoints, the inliers' bounding box must
     * cover at least this share of one image's photo region (the bounding
     * box of its photo blocks). Measured on in-sample composites (a crop of
     * one photo, 12 to 40% of it, pasted over 15 to 42% of another): 0.40 at
     * most; the weakest true copy 0.47 (a night photo in a short screenshot
     * slot), crops, stickers and insets 0.64 or more.
     */
    minPhotoSpread: 0.45,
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
