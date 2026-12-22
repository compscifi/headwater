/** What the browser knows about an example. The link behind a chip never leaves the server. */
export type PublicChip = {
  id: string;
  label: string;
  note: string;
  /** `sample`: runs offline on hand-written subnet answers, with real image matching. `live`: a real post that needs live subnet keys. */
  source: "sample" | "live";
};
