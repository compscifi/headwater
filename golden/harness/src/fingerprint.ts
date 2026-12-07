/** Prints the pre-registration fingerprint: salt, golden-set hash and the sorted held-out ids with their hash. */
import { readFileSync } from "node:fs";
import { fingerprint, loadPreregistration, splitterFor } from "./protocol.js";
import { GOLDEN_SET_PATH, PREREGISTRATION_PATH, loadGoldenSet } from "./load.js";

const set = loadGoldenSet();
const fp = fingerprint(set, readFileSync(GOLDEN_SET_PATH), splitterFor(loadPreregistration(PREREGISTRATION_PATH)));
console.log(`salt:                ${fp.salt}`);
console.log(`golden-set.json:     sha256 ${fp.golden_set_sha256}`);
console.log(`held-out cases:      ${fp.heldout_count} of ${set.cases.length}`);
console.log(`held-out ids sha256: ${fp.heldout_ids_sha256}`);
console.log("held-out ids (sorted):");
for (const id of fp.heldout_ids) console.log(`  ${id}`);
