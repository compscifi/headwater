/** What the browser knows about an example. The link behind a chip never leaves the server. */
export type PublicChip = {
  id: string;
  label: string;
  note: string;
  /** `sample`: replays sample subnet data. `live`: a real post that needs live subnet keys. */
  source: "sample" | "live";
  runnable: boolean;
};
