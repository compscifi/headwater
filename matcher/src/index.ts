export { MATCH_CONFIG, type MatchConfig } from "./config.ts";
export { dhashFromGray, hammingDistance, hashToHex, phashFromGray } from "./hash.ts";
export {
  ImageInputError,
  loadBytes,
  prepareImage,
  type FetchOptions,
  type GrayImage,
  type ImageInput,
  type PreparedImage,
} from "./image.ts";
export { matchKeypoints, type KeypointResult } from "./keypoints.ts";
export { loadOpenCv, openCvLoadMs } from "./opencv.ts";
export {
  comparePrepared,
  decide,
  verifyMatch,
  verifyMatchDetailed,
  type MatchDetails,
  type MatchEvidence,
  type VerifyOptions,
} from "./verify.ts";
