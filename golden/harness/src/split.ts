import { createHash } from "node:crypto";

/**
 * The salt that assigns every case to a split. It is a constant in code and is never stored per case, so a
 * case cannot be moved by editing the set. Changing it reshuffles every case, so it changes the fingerprint.
 */
export const SPLIT_SALT = "headwater-split-v1:";

export type Split = "tuning" | "heldout";

/** The part of a case the split depends on. */
export interface Splittable {
  id: string;
  /** A case added after the first live run is always held out: nothing tuned on it. */
  added_after_first_live_run?: boolean | undefined;
}

/** Held out when the first byte of sha256(salt + id) is below 128, or when the case was added after the first live run. */
export function splitOf(c: Splittable): Split {
  if (c.added_after_first_live_run === true) return "heldout";
  const first = createHash("sha256").update(SPLIT_SALT + c.id).digest()[0] ?? 0;
  return first < 128 ? "heldout" : "tuning";
}

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");
