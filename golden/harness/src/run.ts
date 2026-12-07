/**
 * Golden-set harness.
 *
 *   npm run dry-run       validate the set and chips, print the plan, call nothing
 *   npm run golden        run the real pipeline (core, live adapters, local matcher) on every case
 *
 * Options: --only id,id  --tolerance-days N (default 7)  --timeout-ms N (default 120000)  --out <dir>
 *
 * Each case's result is written to <out>/<run_id>/cases/<id>.json as soon as it finishes, so a run that
 * dies part-way still leaves what it measured; the summary files are written at the end.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createGoldenTrace } from "./core-shim.js";
import { HARNESS_DIR, RESULTS_DIR, checkChips, loadChips, loadGoldenSet } from "./load.js";
import { runCase } from "./run-case.js";
import type { GoldenCase, TraceInput } from "./schema.js";
import { deadlineMs, isScoredPositive } from "./score.js";
import { type CaseResult, summarize, toMarkdown } from "./summary.js";

function describeInput(input: TraceInput): string {
  if (input.kind === "image_url" && input.posted_at) return `${input.kind} ${input.url} (posted ${input.posted_at}, passed to core)`;
  if (input.kind !== "text") return `${input.kind} ${input.url}`;
  const clipped = input.text.length > 40 ? `${input.text.slice(0, 40)}…` : input.text;
  return `text "${clipped}"`;
}

function printPlan(cases: GoldenCase[], maxTolerance: number): void {
  console.log(`Plan: ${cases.length} cases, tolerance cap ${maxTolerance} days. Nothing is called in a dry run.\n`);
  for (const c of cases) {
    const { kind, target_platform, target_date } = c.scoring;
    const tol = isScoredPositive(c) ? `, hit deadline ${new Date(deadlineMs(c, maxTolerance)).toISOString()}` : ", not scored as a hit";
    console.log(`- ${c.id} [${c.category}]`);
    console.log(`    input:  ${describeInput(c.trace_input)}`);
    console.log(`    target: ${kind} ${target_platform} ${target_date}${tol}`);
  }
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
  const chipProblems = checkChips(chips, set);
  if (chipProblems.length) throw new Error(`chips.json is out of step with golden-set.json:\n${chipProblems.join("\n")}`);

  const only = values.only?.split(",").map((s) => s.trim()).filter(Boolean);
  const missing = only?.filter((id) => !ids.has(id)) ?? [];
  if (missing.length) throw new Error(`unknown case ids: ${missing.join(", ")}`);
  const cases = only ? set.cases.filter((c) => only.includes(c.id)) : set.cases;

  console.log(`golden-set.json valid: ${set.cases.length} cases. chips.json valid: ${chips.chips.length} chips.`);
  if (values["dry-run"]) {
    printPlan(cases, maxTolerance);
    return;
  }

  const startedAt = new Date();
  const runId = startedAt.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
  const outDir = values.out ? resolve(values.out) : RESULTS_DIR;
  const trace = await createGoldenTrace({ rawDir: join(outDir, runId, "raw") });
  const casesDir = join(outDir, runId, "cases");
  mkdirSync(casesDir, { recursive: true });
  const results: CaseResult[] = [];
  for (const c of cases) {
    process.stdout.write(`${c.id} … `);
    const r = await runCase(c, trace, maxTolerance, timeoutMs);
    writeFileSync(join(casesDir, `${c.id}.json`), `${JSON.stringify(r, null, 2)}\n`);
    console.log(r.status === "error" ? `error: ${r.error}` : `${r.score?.outcome} (${((r.latency_ms ?? 0) / 1000).toFixed(1)} s)`);
    results.push(r);
  }

  const summary = summarize(results);
  const report = {
    run_id: runId,
    label: summary.label,
    started_at: startedAt.toISOString(),
    finished_at: new Date().toISOString(),
    git_sha: gitSha(),
    tolerance_days: maxTolerance,
    timeout_ms: timeoutMs,
    summary,
    cases: results,
  };
  writeFileSync(join(outDir, `${runId}.json`), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, `${runId}.md`), toMarkdown(runId, maxTolerance, results, summary));
  console.log(`\n${summary.label === "live" ? "Live run" : "Rehearsal (not a measured result)"}. Wrote ${join(outDir, `${runId}.json`)} and .md`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
