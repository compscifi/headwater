/**
 * Golden-set harness.
 *
 *   npm run dry-run                          validate the set and chips, print the plan, call nothing
 *   npm run golden -- --trace-module <path>  run the real pipeline on every case
 *
 * Options: --only id,id  --tolerance-days N (default 7)  --timeout-ms N (default 120000)
 *          --trace-module <file or package dir> (default ../../core)  --out <dir>
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { HARNESS_DIR, RESULTS_DIR, loadChips, loadGoldenSet } from "./load.js";
import type { TraceFn } from "./receipt.js";
import type { GoldenCase, TraceInput } from "./schema.js";
import { SCORED_POSITIVE_KINDS, scoreCase, toleranceDays } from "./score.js";
import { type CaseResult, receiptCost, summarize, toMarkdown } from "./summary.js";

function describeInput(input: TraceInput): string {
  if (input.kind !== "text") return `${input.kind} ${input.url}`;
  const clipped = input.text.length > 40 ? `${input.text.slice(0, 40)}…` : input.text;
  return `text "${clipped}"`;
}

function printPlan(cases: GoldenCase[], maxTolerance: number): void {
  console.log(`Plan: ${cases.length} cases, tolerance cap ${maxTolerance} days. Nothing is called in a dry run.\n`);
  for (const c of cases) {
    const { kind, target_platform, target_date } = c.scoring;
    const tol = SCORED_POSITIVE_KINDS.includes(kind) ? `, tolerance ${toleranceDays(c, maxTolerance).toFixed(2)} d` : "";
    console.log(`- ${c.id} [${c.category}]`);
    console.log(`    input:  ${describeInput(c.trace_input)}`);
    console.log(`    target: ${kind} ${target_platform} ${target_date}${tol}`);
  }
}

type ExportTarget = string | { import?: unknown; default?: unknown } | null | undefined;
interface PackageJson {
  exports?: ExportTarget | { ".": ExportTarget };
  main?: string;
}

function packageEntry(pkg: PackageJson): string | undefined {
  let dot: ExportTarget = pkg.exports as ExportTarget;
  if (dot && typeof dot === "object" && "." in dot) dot = (dot as { ".": ExportTarget })["."];
  if (typeof dot === "string") return dot;
  if (dot && typeof dot === "object") {
    const target = dot.import ?? dot.default;
    if (typeof target === "string") return target;
  }
  return pkg.main;
}

/** Accepts a module file or a package directory (package.json exports/main, then index files). */
function resolveTraceModule(path: string): string {
  const abs = resolve(HARNESS_DIR, path);
  if (!existsSync(abs)) throw new Error(`trace module not found: ${abs}`);
  if (!statSync(abs).isDirectory()) return abs;
  const pkgPath = join(abs, "package.json");
  if (existsSync(pkgPath)) {
    const entry = packageEntry(JSON.parse(readFileSync(pkgPath, "utf8")) as PackageJson);
    if (entry) return join(abs, entry);
  }
  for (const candidate of ["src/index.ts", "index.ts", "dist/index.js", "index.js"]) {
    if (existsSync(join(abs, candidate))) return join(abs, candidate);
  }
  throw new Error(`no entry point found in ${abs}`);
}

async function loadTrace(path: string): Promise<TraceFn> {
  const mod = (await import(pathToFileURL(resolveTraceModule(path)).href)) as { trace?: unknown };
  if (typeof mod.trace !== "function") throw new Error(`${path} does not export a trace function`);
  return mod.trace as TraceFn;
}

function gitSha(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: HARNESS_DIR, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

async function runCase(c: GoldenCase, trace: TraceFn, maxTolerance: number, timeoutMs: number): Promise<CaseResult> {
  const base = { id: c.id, category: c.category, kind: c.scoring.kind };
  const started = performance.now();
  try {
    const receipt = await trace(c.trace_input, { signal: AbortSignal.timeout(timeoutMs) });
    const latency = Math.round(performance.now() - started);
    const { cost, withCost } = receiptCost(receipt);
    return {
      ...base,
      status: "done",
      score: scoreCase(c, receipt, maxTolerance),
      latency_ms: latency,
      cost_usd: cost,
      calls_total: receipt.calls.length,
      calls_with_cost: withCost,
      error: null,
      receipt,
    };
  } catch (err) {
    return {
      ...base,
      status: "error",
      score: null,
      latency_ms: Math.round(performance.now() - started),
      cost_usd: null,
      calls_total: 0,
      calls_with_cost: 0,
      error: err instanceof Error ? err.message : String(err),
      receipt: null,
    };
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      only: { type: "string" },
      "tolerance-days": { type: "string", default: "7" },
      "timeout-ms": { type: "string", default: "120000" },
      "trace-module": { type: "string", default: "../../core" },
      out: { type: "string" },
    },
  });
  const maxTolerance = Number(values["tolerance-days"]);
  const timeoutMs = Number(values["timeout-ms"]);
  if (!(maxTolerance >= 0) || !(timeoutMs > 0)) throw new Error("--tolerance-days and --timeout-ms must be numbers");

  const set = loadGoldenSet();
  const chips = loadChips();
  const ids = new Set(set.cases.map((c) => c.id));
  const unknownChips = chips.chips.filter((chip) => !ids.has(chip.id)).map((chip) => chip.id);
  if (unknownChips.length) throw new Error(`chips.json references unknown cases: ${unknownChips.join(", ")}`);

  const only = values.only?.split(",").map((s) => s.trim()).filter(Boolean);
  const missing = only?.filter((id) => !ids.has(id)) ?? [];
  if (missing.length) throw new Error(`unknown case ids: ${missing.join(", ")}`);
  const cases = only ? set.cases.filter((c) => only.includes(c.id)) : set.cases;

  console.log(`golden-set.json valid: ${set.cases.length} cases. chips.json valid: ${chips.chips.length} chips.`);
  if (values["dry-run"]) {
    printPlan(cases, maxTolerance);
    return;
  }

  const trace = await loadTrace(values["trace-module"]);
  const startedAt = new Date();
  const results: CaseResult[] = [];
  for (const c of cases) {
    process.stdout.write(`${c.id} … `);
    const r = await runCase(c, trace, maxTolerance, timeoutMs);
    console.log(r.status === "error" ? `error: ${r.error}` : `${r.score?.outcome} (${((r.latency_ms ?? 0) / 1000).toFixed(1)} s)`);
    results.push(r);
  }

  const summary = summarize(results);
  const runId = startedAt.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
  const outDir = values.out ? resolve(values.out) : RESULTS_DIR;
  mkdirSync(outDir, { recursive: true });
  const report = {
    run_id: runId,
    started_at: startedAt.toISOString(),
    finished_at: new Date().toISOString(),
    git_sha: gitSha(),
    trace_module: values["trace-module"],
    tolerance_days: maxTolerance,
    timeout_ms: timeoutMs,
    summary,
    cases: results,
  };
  writeFileSync(join(outDir, `${runId}.json`), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, `${runId}.md`), toMarkdown(runId, maxTolerance, results, summary));
  console.log(`\nWrote ${join(outDir, `${runId}.json`)} and .md`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
