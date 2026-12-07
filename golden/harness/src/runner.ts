import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLedger, type LedgerEntry, readLedger, selectCases } from "./protocol.js";
import type { TraceFn } from "./receipt.js";
import { runCase } from "./run-case.js";
import type { GoldenSet } from "./schema.js";
import type { Split } from "./split.js";
import { sha256 } from "./split.js";
import { type CaseResult, type RunSummary, summarize, toMarkdown } from "./summary.js";

export interface RunOptions {
  set: GoldenSet;
  goldenSetPath: string;
  split?: Split;
  heldoutFinal?: boolean;
  only?: string[];
  maxTolerance: number;
  timeoutMs: number;
  outDir: string;
  ledgerPath: string;
  /** True when `createTrace` builds the live pipeline. A held-out run is logged either way, marked live or rehearsal. */
  live: boolean;
  createTrace: (rawDir: string) => Promise<TraceFn>;
  gitSha: () => string | null;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface RunReport {
  run_id: string;
  split: Split;
  label: RunSummary["label"];
  started_at: string;
  finished_at: string;
  git_sha: string | null;
  tolerance_days: number;
  timeout_ms: number;
  heldout_ledger_runs: number;
  summary: RunSummary;
  cases: CaseResult[];
}

/**
 * Runs the selected split. For a held-out run the ledger entry is written after the trace is built (so a
 * missing key leaves no entry) and before the first case starts, so a run stopped part-way is still recorded.
 */
export async function runGolden(o: RunOptions): Promise<RunReport> {
  const split = o.split ?? "tuning";
  const cases = selectCases(o.set, { split, heldoutFinal: o.heldoutFinal, only: o.only });
  const now = o.now ?? (() => new Date());
  const log = o.log ?? ((line: string) => process.stdout.write(line));
  const startedAt = now();
  const runId = startedAt.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
  const trace = await o.createTrace(join(o.outDir, runId, "raw"));

  if (split === "heldout") {
    const entry: LedgerEntry = {
      run_id: runId,
      started_at: startedAt.toISOString(),
      git_sha: o.gitSha(),
      golden_set_sha256: sha256(readFileSync(o.goldenSetPath)),
      case_ids: cases.map((c) => c.id),
      mode: o.live ? "live" : "rehearsal",
    };
    appendLedger(o.ledgerPath, entry);
  }

  const casesDir = join(o.outDir, runId, "cases");
  mkdirSync(casesDir, { recursive: true });
  const results: CaseResult[] = [];
  for (const c of cases) {
    log(`${c.id} (${split}) … `);
    const r = await runCase(c, trace, o.maxTolerance, o.timeoutMs);
    writeFileSync(join(casesDir, `${c.id}.json`), `${JSON.stringify(r, null, 2)}\n`);
    log(`${r.status === "error" ? `error: ${r.error}` : `${r.score?.outcome} (${((r.latency_ms ?? 0) / 1000).toFixed(1)} s)`}\n`);
    results.push(r);
  }

  const summary = summarize(results);
  const ledgerRuns = readLedger(o.ledgerPath).entries.length;
  const report: RunReport = {
    run_id: runId,
    split,
    label: summary.label,
    started_at: startedAt.toISOString(),
    finished_at: now().toISOString(),
    git_sha: o.gitSha(),
    tolerance_days: o.maxTolerance,
    timeout_ms: o.timeoutMs,
    heldout_ledger_runs: ledgerRuns,
    summary,
    cases: results,
  };
  mkdirSync(o.outDir, { recursive: true });
  writeFileSync(join(o.outDir, `${runId}.json`), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(o.outDir, `${runId}.md`), toMarkdown(runId, o.maxTolerance, results, summary, { heldout_ledger_runs: ledgerRuns, split }));
  return report;
}
