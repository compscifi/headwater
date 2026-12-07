/**
 * Writes golden/preregistration.json: the salt, the golden-set hash and the held-out ids, before the first
 * live run. Refuses to overwrite an existing file. Commit it; a held-out run will not start without it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { GOLDEN_SET_PATH, PREREGISTRATION_PATH, loadGoldenSet } from "./load.js";
import { loadPreregistration, makePreregistration } from "./protocol.js";

if (loadPreregistration(PREREGISTRATION_PATH)) {
  console.error(`${PREREGISTRATION_PATH} already exists. A pre-registration is written once and never edited.`);
  process.exit(1);
}
const p = makePreregistration(loadGoldenSet(), readFileSync(GOLDEN_SET_PATH), new Date());
writeFileSync(PREREGISTRATION_PATH, `${JSON.stringify(p, null, 2)}\n`);
console.log(`Wrote ${PREREGISTRATION_PATH}: ${p.heldout_ids.length} held-out ids of ${p.case_ids.length} cases (sha256 ${p.heldout_ids_sha256}).`);
console.log("Commit it before the first live run.");
