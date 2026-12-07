import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { COVERED_PLATFORMS, type GoldenCase, type GoldenSet } from "./schema.js";
import { SPLIT_SALT, type Split, type Splittable, sha256, splitOf } from "./split.js";

export type SplitFn = (c: Splittable) => Split;

export interface PlanOptions {
  /** Which split to run. Defaults to tuning. */
  split?: Split;
  /** Required to run the held-out split. */
  heldoutFinal?: boolean;
  only?: string[];
  /** The split rule in force; defaults to the bare hash rule. See `splitterFor`. */
  splitter?: SplitFn;
}

/**
 * The cases a run may touch. Tuning by default; held-out only with `--split heldout --heldout-final`.
 * An id named in `only` that is not in the chosen split is an error, never silently skipped.
 */
export function selectCases(set: GoldenSet, opts: PlanOptions = {}): GoldenCase[] {
  const split = opts.split ?? "tuning";
  const splitter = opts.splitter ?? splitOf;
  if (split === "heldout" && opts.heldoutFinal !== true) {
    throw new Error("running held-out cases needs both --split heldout and --heldout-final; each such run is recorded in the ledger");
  }
  if (split === "heldout" && opts.only) {
    throw new Error("--only cannot be used with --heldout-final: a partial held-out run would still use up those cases and could become the counted run. Smoke-test on the tuning split");
  }
  if (opts.heldoutFinal === true && split !== "heldout") throw new Error("--heldout-final only goes with --split heldout");
  const inSplit = set.cases.filter((c) => splitter(c) === split);
  if (!opts.only) return inSplit;
  const known = new Set(set.cases.map((c) => c.id));
  const unknown = opts.only.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`unknown case ids: ${unknown.join(", ")}`);
  const ids = new Set(inSplit.map((c) => c.id));
  const outside = opts.only.filter((id) => !ids.has(id));
  if (outside.length) throw new Error(`not in the ${split} split: ${outside.join(", ")}`);
  return inSplit.filter((c) => opts.only?.includes(c.id));
}

/** What a live run's options were. Two entries with different tolerances are visibly different runs. */
export interface HeldoutEntry {
  kind: "heldout";
  run_id: string;
  started_at: string;
  git_sha: string | null;
  /** The tree had no uncommitted change outside golden/results when the run started. */
  dirty: false;
  golden_set_sha256: string;
  case_ids: string[];
  /** "live" when the run used the live pipeline; "rehearsal" otherwise. A rehearsal is logged too. */
  mode: "live" | "rehearsal";
  tolerance_days: number;
  timeout_ms: number;
  only: string[] | null;
}

/** A re-scoring of a stored run with the current review lists. No subnet call is made. */
export interface RescoreEntry {
  kind: "rescore";
  run_id: string;
  rescored_run_id: string;
  started_at: string;
  git_sha: string | null;
  dirty: false;
  golden_set_sha256: string;
}

export type LedgerEntry = HeldoutEntry | RescoreEntry;

export interface Ledger {
  version: 1;
  /** The run id of the first live held-out run: the counted run. Set once, by the harness. */
  first_live_run_id: string | null;
  entries: LedgerEntry[];
}

/**
 * The ledger is tracked in git, so a missing file means a checkout or merge lost it. A missing ledger is an
 * error: recreating it would restart the count at zero and hide that held-out runs were made.
 */
export function readLedger(path: string): Ledger {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`${path} is missing. The held-out ledger is tracked in git: restore it from history (git checkout -- golden/results/heldout-ledger.json); never recreate it.`);
    }
    throw err;
  }
  const parsed = JSON.parse(text) as Partial<Ledger>;
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) throw new Error(`${path} is not a held-out ledger; refusing to overwrite it`);
  return { version: 1, first_live_run_id: parsed.first_live_run_id ?? null, entries: parsed.entries };
}

/**
 * Appends one entry. It reads the whole ledger first and refuses to continue if the file is missing or
 * unreadable, so an entry can be added but never lost; nothing here removes or rewrites an earlier entry.
 */
export function appendLedger(path: string, entry: LedgerEntry): Ledger {
  const ledger = readLedger(path);
  const firstLive = ledger.first_live_run_id ?? (entry.kind === "heldout" && entry.mode === "live" ? entry.run_id : null);
  const next: Ledger = { version: 1, first_live_run_id: firstLive, entries: [...ledger.entries, entry] };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
  return next;
}

export const heldoutEntries = (l: Ledger): HeldoutEntry[] => l.entries.filter((e): e is HeldoutEntry => e.kind === "heldout");

/** Says whether a held-out run is the counted one, from the ledger alone. */
export function runLabel(l: Ledger, runId: string): string {
  const entry = heldoutEntries(l).find((e) => e.run_id === runId);
  if (!entry) return "Not in the held-out ledger";
  if (entry.mode === "rehearsal") return "Held-out rehearsal (not a counted run)";
  if (l.first_live_run_id === runId) return "Counted run (first live held-out run)";
  const k = heldoutEntries(l).filter((e) => e.mode === "live").findIndex((e) => e.run_id === runId);
  return `Repeat #${k} (not the counted result; the counted run is ${l.first_live_run_id ?? "none"})`;
}

/** The held-out list, fixed before the first live run. Written by `npm run preregister`, never edited. */
export interface Preregistration {
  version: 1;
  salt: string;
  created_at: string;
  golden_set_sha256: string;
  /** Every case id at the time, so a later id can be told apart from one that was always there. */
  case_ids: string[];
  heldout_ids: string[];
  /** sha256 of the sorted held-out ids joined with "\n". */
  heldout_ids_sha256: string;
}

export function makePreregistration(set: GoldenSet, goldenSetBytes: Buffer, now: Date): Preregistration {
  const fp = fingerprint(set, goldenSetBytes);
  return {
    version: 1,
    salt: fp.salt,
    created_at: now.toISOString(),
    golden_set_sha256: fp.golden_set_sha256,
    case_ids: set.cases.map((c) => c.id).sort(),
    heldout_ids: fp.heldout_ids,
    heldout_ids_sha256: fp.heldout_ids_sha256,
  };
}

export function loadPreregistration(path: string): Preregistration | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const p = JSON.parse(text) as Preregistration;
  if (p.version !== 1 || !Array.isArray(p.heldout_ids) || !Array.isArray(p.case_ids)) throw new Error(`${path} is not a pre-registration`);
  return p;
}

/**
 * The split rule in force. Without a pre-registration it is the hash rule. With one, the registered list wins
 * over the hash: an id in `heldout_ids` is held out even if a changed salt would now hash it to tuning, and an
 * id the pre-registration never listed is held out because it was added later and never tuned on. Only an id
 * registered as a case and not as held out falls back to the hash.
 */
export function splitterFor(prereg: Preregistration | null): SplitFn {
  if (!prereg) return splitOf;
  const heldout = new Set(prereg.heldout_ids);
  const known = new Set(prereg.case_ids);
  return (c) => (heldout.has(c.id) || !known.has(c.id) || c.added_after_first_live_run === true ? "heldout" : splitOf(c));
}

/** Reasons a held-out run must not start. Empty when the held-out list still contains every pre-registered id. */
export function preregistrationProblems(set: GoldenSet, prereg: Preregistration | null): string[] {
  if (!prereg) return ["no golden/preregistration.json: run `npm run preregister`, commit it, then run held-out"];
  const problems: string[] = [];
  if (prereg.salt !== SPLIT_SALT) problems.push(`the salt changed (${prereg.salt} is pre-registered, the code has ${SPLIT_SALT})`);
  if (sha256(prereg.heldout_ids.join("\n")) !== prereg.heldout_ids_sha256) problems.push("the pre-registered held-out ids do not match their own hash");
  const splitter = splitterFor(prereg);
  const current = new Map(set.cases.map((c) => [c.id, splitter(c)]));
  for (const id of prereg.heldout_ids) {
    const now = current.get(id);
    if (now === undefined) problems.push(`pre-registered held-out id ${id} is gone from the set (removed or renamed)`);
    else if (now !== "heldout") problems.push(`pre-registered held-out id ${id} is no longer held out`);
  }
  return problems;
}

export interface Fingerprint {
  salt: string;
  golden_set_sha256: string;
  heldout_count: number;
  /** Sorted. */
  heldout_ids: string[];
  /** sha256 of the sorted ids joined with "\n", no trailing newline. */
  heldout_ids_sha256: string;
}

/** Everything a pre-registration needs, and nothing that varies between runs. */
export function fingerprint(set: GoldenSet, goldenSetBytes: Buffer, splitter: SplitFn = splitOf): Fingerprint {
  const ids = set.cases.filter((c) => splitter(c) === "heldout").map((c) => c.id).sort();
  return {
    salt: SPLIT_SALT,
    golden_set_sha256: sha256(goldenSetBytes),
    heldout_count: ids.length,
    heldout_ids: ids,
    heldout_ids_sha256: sha256(ids.join("\n")),
  };
}

/** Paths with uncommitted changes under the repo, ignoring the results directory. Empty when clean. */
export function dirtyPaths(repoRoot: string): string[] {
  const out = execFileSync("git", ["status", "--porcelain", "--", ".", ":(exclude)golden/results"], { cwd: repoRoot, encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

export interface SplitTable {
  /** category -> split -> count */
  rows: { category: string; tuning: number; heldout: number }[];
  totals: { tuning: number; heldout: number };
}

export function splitTable(cases: GoldenCase[], splitter: SplitFn = splitOf): SplitTable {
  const byCat = new Map<string, { tuning: number; heldout: number }>();
  const totals = { tuning: 0, heldout: 0 };
  for (const c of cases) {
    const row = byCat.get(c.category) ?? { tuning: 0, heldout: 0 };
    row[splitter(c)]++;
    totals[splitter(c)]++;
    byCat.set(c.category, row);
  }
  return { rows: [...byCat].sort(([a], [b]) => a.localeCompare(b)).map(([category, r]) => ({ category, ...r })), totals };
}

export interface LivenessCounts {
  live: number;
  gone: number;
  unknown: number;
  /** Of `unknown`, how many have no check recorded at all. */
  unrecorded: number;
}

/**
 * Origins on a platform Headwater searches: the earliest covered copy, or the expected earliest copy when it
 * is itself on a covered platform. Cases whose origin is elsewhere or unknown have no covered origin to check.
 */
export function livenessCounts(cases: GoldenCase[]): LivenessCounts & { origins: number } {
  const covered = COVERED_PLATFORMS as readonly string[];
  const out = { live: 0, gone: 0, unknown: 0, unrecorded: 0, origins: 0 };
  for (const c of cases) {
    const origin = c.earliest_on_covered_platforms ?? (covered.includes(c.expected_earliest.platform) ? c.expected_earliest : null);
    if (!origin) continue;
    out.origins++;
    const status = origin.liveness?.status ?? "unknown";
    out[status]++;
    if (!origin.liveness) out.unrecorded++;
  }
  return out;
}
