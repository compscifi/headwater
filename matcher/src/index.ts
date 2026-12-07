export { MATCH_CONFIG, type MatchConfig } from "./config.ts";
export { dhashFromGray, hammingDistance, hashToHex, phashFromGray } from "./hash.ts";
export { isPublicAddress } from "./address.ts";
export { ImageInputError, MatchTimeoutError } from "./errors.ts";
export { fetchImage, type FetchOptions } from "./fetch.ts";
export { loadBytes, prepareImage, type GrayImage, type ImageInput, type PreparedImage } from "./image.ts";
export { matchKeypoints, type KeypointResult } from "./keypoints.ts";
export type { Agreement, FineAgreement } from "./photometric.ts";
export { loadOpenCv, openCvLoadMs } from "./opencv.ts";
export { createMatcherPool, type MatcherPool, type MatcherPoolOptions, type PoolVerifyOptions } from "./pool.ts";
export {
  comparePrepared,
  decide,
  verifyMatch,
  verifyMatchDetailed,
  VERIFIED_MEANING,
  type MatchDetails,
  type MatchEvidence,
  type VerifyOptions,
} from "./verify.ts";
