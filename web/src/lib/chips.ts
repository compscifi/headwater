/** What the browser knows about an example. The link behind a chip never leaves the server. */
export type PublicChip = {
  id: string;
  label: string;
  note: string;
  /** `sample`: runs offline on hand-written subnet answers, with real image matching. `live`: a real post that needs live subnet keys. */
  source: "sample" | "live";
  runnable: boolean;
  /** Why it cannot run: `needs_keys` (no live subnet keys), `unconfirmed` (keys set, no live run has confirmed it), else null. */
  locked: "needs_keys" | "unconfirmed" | null;
};
