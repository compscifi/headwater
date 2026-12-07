/**
 * Re-applies the current `confirmed_older_copies` and `rejected_copies` to a stored run's receipts.
 *
 *   npm run rescore -- <run_id>
 *
 * Offline: it reads `results/<run_id>.json` and scores the receipts it holds. It never builds the
 * pipeline and makes no subnet call. A held-out run's rescore is appended to the ledger.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLedger, type Preregistration, preregistrationProblems, readLedger, runLabel, splitterFor, type RescoreEntry } from "./protocol.js";
import { parseReceipt } from "./receipt.js";
import type { GoldenSet } from "./schema.js";
import { scoreCase } from "./score.js";
import { sha256 } from "./split.js";
import { type CaseResult, summarize, toMarkdown } from "./summary.js";
import type { RunReport } from "./runner.js";

export interface RescoreOptions {
  runId: string;
  set: GoldenSet;
  goldenSetPath: string;
  outDir: string;
  ledgerPath: string;
  prereg: Preregistration | null;
  dirtyPaths: () => string[];
  gitSha: () => string | null;
  now?: () => Date;
}

export function rescoreRun(o: RescoreOptions): { jsonPath: string; mdPath: string; results: CaseResult[] } {
  const report = JSON.parse(readFileSync(join(o.outDir, `${o.runId}.json`), "utf8")) as RunReport;
  const splitter = splitterFor(o.prereg);
  const heldout = report.split === "heldout";
  if (heldout) {
    const problems = preregistrationProblems(o.set, o.prereg);
    if (problems.length) throw new Error(`rescore refused:\n- ${problems.join("\n- ")}`);
    const dirty = o.dirtyPaths();
    if (dirty.length) throw new Error(`rescore refused: commit the review lists first, so the ledger can point at them:\n${dirty.slice(0, 10).join("\n")}`);
    readLedger(o.ledgerPath);
  }
  const byId = new Map(o.set.cases.map((c) => [c.id, c]));
  const results = report.cases.map((r): CaseResult => {
    const c = byId.get(r.id);
    if (!c) throw new Error(`case ${r.id} is no longer in golden-set.json`);
    const kept = { ...r, split: splitter(c), media_type: c.media.type };
    if (r.status !== "done" || r.receipt === null) return kept;
    const parsed = parseReceipt(r.receipt);
    if (!parsed.ok) throw new Error(`stored receipt for ${r.id} no longer parses: ${parsed.error}`);
    return { ...kept, score: scoreCase(c, parsed.receipt, report.tolerance_days) };
  });
  const summary = summarize(results);
  const started = (o.now ?? (() => new Date()))();
  const stamp = started.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
  let label = `Rescore of ${o.runId} with the review lists as committed now`;
  let heldoutRuns = 0;
  if (heldout) {
    const entry: RescoreEntry = {
      kind: "rescore",
      run_id: `${o.runId}.rescore-${stamp}`,
      rescored_run_id: o.runId,
      started_at: started.toISOString(),
      git_sha: o.gitSha(),
      dirty: false,
      golden_set_sha256: sha256(readFileSync(o.goldenSetPath)),
    };
    const ledger = appendLedger(o.ledgerPath, entry);
    heldoutRuns = ledger.entries.filter((e) => e.kind === "heldout").length;
    label = `${label}. Original: ${runLabel(ledger, o.runId)}`;
  }
  const base = join(o.outDir, `${o.runId}.rescored-${stamp}`);
  writeFileSync(`${base}.json`, `${JSON.stringify({ ...report, rescored_at: started.toISOString(), summary, cases: results }, null, 2)}\n`);
  writeFileSync(`${base}.md`, toMarkdown(o.runId, report.tolerance_days, results, summary, { heldout_ledger_runs: heldoutRuns, split: report.split, run_label: label }));
  return { jsonPath: `${base}.json`, mdPath: `${base}.md`, results };
}
