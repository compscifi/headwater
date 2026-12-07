import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { COVERED_PLATFORMS, type GoldenCase, type GoldenSet } from "./schema.js";
import { SPLIT_SALT, type Split, sha256, splitOf } from "./split.js";

export interface PlanOptions {
  /** Which split to run. Defaults to tuning. */
  split?: Split;
  /** Required to run the held-out split. */
  heldoutFinal?: boolean;
  only?: string[];
}

/**
 * The cases a run may touch. Tuning by default; held-out only with `--split heldout --heldout-final`.
 * An id named in `only` that is not in the chosen split is an error, never silently skipped.
 */
export function selectCases(set: GoldenSet, opts: PlanOptions = {}): GoldenCase[] {
  const split = opts.split ?? "tuning";
  if (split === "heldout" && opts.heldoutFinal !== true) {
    throw new Error("running held-out cases needs both --split heldout and --heldout-final; each such run is recorded in the ledger");
  }
  if (opts.heldoutFinal === true && split !== "heldout") throw new Error("--heldout-final only goes with --split heldout");
  const inSplit = set.cases.filter((c) => splitOf(c) === split);
  if (!opts.only) return inSplit;
  const known = new Set(set.cases.map((c) => c.id));
  const unknown = opts.only.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`unknown case ids: ${unknown.join(", ")}`);
  const ids = new Set(inSplit.map((c) => c.id));
  const outside = opts.only.filter((id) => !ids.has(id));
  if (outside.length) throw new Error(`not in the ${split} split: ${outside.join(", ")}`);
  return inSplit.filter((c) => opts.only?.includes(c.id));
}

export interface LedgerEntry {
  run_id: string;
  started_at: string;
  git_sha: string | null;
  golden_set_sha256: string;
  case_ids: string[];
  /** "live" when the run used the live pipeline; "rehearsal" otherwise. A rehearsal is logged too. */
  mode: "live" | "rehearsal";
}

export interface Ledger {
  version: 1;
  entries: LedgerEntry[];
}

export function readLedger(path: string): Ledger {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, entries: [] };
    throw err;
  }
  const parsed = JSON.parse(text) as Partial<Ledger>;
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) throw new Error(`${path} is not a held-out ledger; refusing to overwrite it`);
  return { version: 1, entries: parsed.entries };
}

/**
 * Appends one entry. It reads the whole ledger first and refuses to continue if the file is unreadable,
 * so an entry can be added but never lost; nothing here removes or rewrites an earlier entry.
 */
export function appendLedger(path: string, entry: LedgerEntry): Ledger {
  const ledger = readLedger(path);
  const next: Ledger = { version: 1, entries: [...ledger.entries, entry] };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
  return next;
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
export function fingerprint(set: GoldenSet, goldenSetBytes: Buffer): Fingerprint {
  const ids = set.cases.filter((c) => splitOf(c) === "heldout").map((c) => c.id).sort();
  return {
    salt: SPLIT_SALT,
    golden_set_sha256: sha256(goldenSetBytes),
    heldout_count: ids.length,
    heldout_ids: ids,
    heldout_ids_sha256: sha256(ids.join("\n")),
  };
}

export interface SplitTable {
  /** category -> split -> count */
  rows: { category: string; tuning: number; heldout: number }[];
  totals: { tuning: number; heldout: number };
}

export function splitTable(cases: GoldenCase[]): SplitTable {
  const byCat = new Map<string, { tuning: number; heldout: number }>();
  const totals = { tuning: 0, heldout: 0 };
  for (const c of cases) {
    const row = byCat.get(c.category) ?? { tuning: 0, heldout: 0 };
    row[splitOf(c)]++;
    totals[splitOf(c)]++;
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
