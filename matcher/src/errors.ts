/**
 * The input could not be checked: unfetchable, refused, oversized or not an
 * image. Callers report "could not check", never "not a copy".
 */
export class ImageInputError extends Error {
  override name = "ImageInputError";
}

/**
 * A comparison ran past its deadline (or was aborted) and its worker was
 * terminated. Like every ImageInputError it means "could not check".
 */
export class MatchTimeoutError extends ImageInputError {
  override name = "MatchTimeoutError";
}
