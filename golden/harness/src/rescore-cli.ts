import { dirtyPaths } from "./protocol.js";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { GOLDEN_DIR, GOLDEN_SET_PATH, HARNESS_DIR, PREREGISTRATION_PATH, RESULTS_DIR, loadGoldenSet } from "./load.js";
import { loadPreregistration } from "./protocol.js";
import { rescoreRun } from "./rescore.js";

const runId = process.argv[2];
if (!runId) {
  console.error("usage: npm run rescore -- <run_id>");
  process.exit(1);
}
const { jsonPath, mdPath } = rescoreRun({
  runId,
  set: loadGoldenSet(),
  goldenSetPath: GOLDEN_SET_PATH,
  outDir: RESULTS_DIR,
  ledgerPath: join(RESULTS_DIR, "heldout-ledger.json"),
  prereg: loadPreregistration(PREREGISTRATION_PATH),
  dirtyPaths: () => dirtyPaths(resolve(GOLDEN_DIR, "..")),
  gitSha: () => {
    try {
      return execFileSync("git", ["rev-parse", "HEAD"], { cwd: HARNESS_DIR, encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  },
});
console.log(`Rescored ${runId} offline (no subnet call). Wrote ${jsonPath} and ${mdPath}`);
console.log("If the run was held-out, commit golden/results/heldout-ledger.json with the rescored report.");
