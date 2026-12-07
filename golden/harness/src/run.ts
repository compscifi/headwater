/**
 * Golden-set harness.
 *
 *   npm run dry-run       validate the set and chips, print the plan and the split, call nothing
 *   npm run golden        run the real pipeline (core, live adapters, local matcher) on the tuning split
 *   npm run golden -- --split heldout --heldout-final    the held-out split; recorded in the ledger first
 *
 * Options: --only id,id  --split tuning|heldout  --heldout-final  --tolerance-days N (default 7)
 *          --timeout-ms N (default 120000)  --out <dir>
 *
 * Each case's result is written to <out>/<run_id>/cases/<id>.json as soon as it finishes, so a run that
 * dies part-way still leaves what it measured; the summary files are written at the end.
 */
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createGoldenTrace } from "./core-shim.js";
import { GOLDEN_DIR, GOLDEN_SET_PATH, HARNESS_DIR, PREREGISTRATION_PATH, RESULTS_DIR, checkChips, loadChips, loadGoldenSet } from "./load.js";
import { dirtyPaths, livenessCounts, loadPreregistration, type Preregistration, preregistrationProblems, type SplitFn, selectCases, splitTable, splitterFor } from "./protocol.js";
import { runGolden } from "./runner.js";
import type { GoldenCase, TraceInput } from "./schema.js";
import { deadlineMs, isScoredPositive } from "./score.js";
import type { Split } from "./split.js";

function describeInput(input: TraceInput): string {
  if (input.kind === "image_url" && input.posted_at) return `${input.kind} ${input.url} (posted ${input.posted_at}, passed to core)`;
  if (input.kind !== "text") return `${input.kind} ${input.url}`;
  const clipped = input.text.length > 40 ? `${input.text.slice(0, 40)}…` : input.text;
  return `text "${clipped}"`;
}

function printSplit(all: GoldenCase[], splitter: SplitFn): void {
  const t = splitTable(all, splitter);
  console.log("\nSplit (by hash of the case id; see golden/README.md):");
  console.log(`  ${"category".padEnd(22)} tuning  heldout`);
  for (const r of t.rows) console.log(`  ${r.category.padEnd(22)} ${String(r.tuning).padStart(6)}  ${String(r.heldout).padStart(7)}`);
  console.log(`  ${"total".padEnd(22)} ${String(t.totals.tuning).padStart(6)}  ${String(t.totals.heldout).padStart(7)}`);
  const l = livenessCounts(all);
  console.log(
    `\nOrigins on covered platforms: ${l.origins}. Liveness: ${l.live} live, ${l.gone} gone, ${l.unknown} unknown (${l.unrecorded} with no check recorded).`,
  );
}

function printPlan(cases: GoldenCase[], all: GoldenCase[], maxTolerance: number, splitter: SplitFn): void {
  console.log(`Plan: ${cases.length} cases, tolerance cap ${maxTolerance} days. Nothing is called in a dry run.\n`);
  for (const c of cases) {
    const { kind, target_platform, target_date } = c.scoring;
    const tol = isScoredPositive(c) ? `, hit deadline ${new Date(deadlineMs(c, maxTolerance)).toISOString()}` : ", not scored as a hit";
    console.log(`- ${c.id} [${c.category}] ${splitter(c)}${c.added_after_first_live_run ? " (flagged held out)" : ""}`);
    console.log(`    input:  ${describeInput(c.trace_input)}`);
    console.log(`    target: ${kind} ${target_platform} ${target_date}${tol}`);
  }
  printSplit(all, splitter);
}

function gitSha(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: HARNESS_DIR, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      only: { type: "string" },
      split: { type: "string", default: "tuning" },
      "heldout-final": { type: "boolean", default: false },
      "tolerance-days": { type: "string", default: "7" },
      "timeout-ms": { type: "string", default: "120000" },
      out: { type: "string" },
    },
  });
  const maxTolerance = Number(values["tolerance-days"]);
  const timeoutMs = Number(values["timeout-ms"]);
  if (!(maxTolerance >= 0) || !(timeoutMs > 0)) throw new Error("--tolerance-days and --timeout-ms must be numbers");

  const set = loadGoldenSet();
  const chips = loadChips();
  const ids = new Set(set.cases.map((c) => c.id));
  const prereg = loadPreregistration(PREREGISTRATION_PATH);
  const splitter = splitterFor(prereg);
  const chipProblems = checkChips(chips, set, splitter);
  if (chipProblems.length) throw new Error(`chips.json is out of step with golden-set.json:\n${chipProblems.join("\n")}`);

  const only = values.only?.split(",").map((s) => s.trim()).filter(Boolean);
  const split = values.split;
  if (split !== "tuning" && split !== "heldout") throw new Error("--split must be tuning or heldout");
  const heldoutFinal = values["heldout-final"];

  console.log(`golden-set.json valid: ${set.cases.length} cases. chips.json valid: ${chips.chips.length} chips.`);
  if (values["dry-run"]) {
    const known = new Set(set.cases.map((c) => c.id));
    const missing = only?.filter((id) => !known.has(id)) ?? [];
    if (missing.length) throw new Error(`unknown case ids: ${missing.join(", ")}`);
    printPlan(only ? set.cases.filter((c) => only.includes(c.id)) : set.cases, set.cases, maxTolerance, splitter);
    const problems = preregistrationProblems(set, prereg);
    console.log(`\nPre-registration: ${prereg ? (problems.length ? `PROBLEMS: ${problems.join("; ")}` : `ok (${prereg.heldout_ids.length} held-out ids, written ${prereg.created_at})`) : "none yet (run npm run preregister before the first held-out run)"}`);
    return;
  }

  selectCases(set, { split, heldoutFinal, only, splitter });
  const outDir = values.out ? resolve(values.out) : RESULTS_DIR;
  const report = await runGolden({
    set,
    goldenSetPath: GOLDEN_SET_PATH,
    split: split as Split,
    heldoutFinal,
    only,
    maxTolerance,
    timeoutMs,
    outDir,
    ledgerPath: join(RESULTS_DIR, "heldout-ledger.json"),
    prereg: prereg satisfies Preregistration | null,
    dirtyPaths: () => dirtyPaths(resolve(GOLDEN_DIR, "..")),
    live: true,
    createTrace: (rawDir) => createGoldenTrace({ rawDir }),
    gitSha,
  });
  console.log(`\n${report.label === "live" ? "Live run" : "Rehearsal (not a measured result)"}. Wrote ${join(outDir, `${report.run_id}.json`)} and .md`);
  if (report.run_label) console.log(report.run_label);
  if (split === "heldout") console.log("Commit the ledger now: git add golden/results/heldout-ledger.json golden/results/" + report.run_id + "*");
  console.log(`Held-out ledger holds ${report.heldout_ledger_runs} run${report.heldout_ledger_runs === 1 ? "" : "s"}.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
