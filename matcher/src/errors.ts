/**
 * The input could not be checked: unfetchable, refused, oversized or not an
 * image. Callers report "could not check", never "not a copy".
 */
export class ImageInputError extends Error {
  override name = "ImageInputError";
}
