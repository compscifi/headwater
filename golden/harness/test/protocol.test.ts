import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { GOLDEN_SET_PATH, checkChips, loadChips, loadGoldenSet } from "../src/load.js";
import { goldenSetJsonSchema } from "../src/json-schema.js";
import { appendLedger, fingerprint, livenessCounts, type HeldoutEntry, makePreregistration, preregistrationProblems, readLedger, runLabel, selectCases, splitterFor, splitTable } from "../src/protocol.js";
import { rescoreRun } from "../src/rescore.js";
import type { Receipt } from "../src/receipt.js";
import { runGolden } from "../src/runner.js";
import { GoldenSet, Liveness } from "../src/schema.js";
import { scoreCase, type Outcome } from "../src/score.js";
import { sha256, SPLIT_SALT, splitOf } from "../src/split.js";
import { formatProportion, wilson } from "../src/stats.js";
import { type CaseResult, summarize, toMarkdown } from "../src/summary.js";
import { asLive, fixtureReceipt, makeCase, withHeadwater } from "./helpers.js";

const set = loadGoldenSet();
const rawText = readFileSync(GOLDEN_SET_PATH, "utf8");
const raw = JSON.parse(rawText) as { cases: Record<string, unknown>[] };
const tmp = () => mkdtempSync(join(tmpdir(), "hw-golden-"));
let fixture: Receipt;
let live: Receipt;

beforeAll(async () => {
  fixture = await fixtureReceipt();
  live = asLive(fixture);
});

describe("split", () => {
  it("assigns a fixed split to known ids (golden vector)", () => {
    expect(SPLIT_SALT).toBe("headwater-split-v1:");
    expect(splitOf({ id: "pope-puffer-2023" })).toBe("tuning"); // first byte 131
    expect(splitOf({ id: "pentagon-explosion-2023" })).toBe("tuning"); // 207
    expect(splitOf({ id: "helene-girl-puppy-2024" })).toBe("heldout"); // 19
    expect(splitOf({ id: "milton-space-maysak-2024" })).toBe("heldout"); // 120
  });

  it("is deterministic and does not depend on any other case", () => {
    const first = set.cases.map((c) => splitOf(c));
    expect(set.cases.map((c) => splitOf(c))).toEqual(first);
    expect([...set.cases].reverse().map((c) => splitOf(c)).reverse()).toEqual(first);
  });

  it("always holds out a case added after the first live run", () => {
    expect(splitOf({ id: "pope-puffer-2023", added_after_first_live_run: true })).toBe("heldout");
    expect(splitOf({ id: "pope-puffer-2023", added_after_first_live_run: false })).toBe("tuning");
  });

  it("is never stored per case: the schema has no split field", () => {
    expect(JSON.stringify(raw)).not.toMatch(/"split"/);
  });
});

describe("chips and the split", () => {
  const chips = loadChips();

  it("has no per-case demo field", () => {
    expect(JSON.stringify(raw)).not.toMatch(/"demo"/);
    expect(JSON.stringify(goldenSetJsonSchema())).not.toMatch(/"demo"/);
  });

  it("keeps every chip on a tuning case", () => {
    expect(checkChips(chips, set)).toEqual([]);
    for (const chip of chips.chips) expect(splitOf({ id: chip.id }), chip.id).toBe("tuning");
  });

  it("rejects a chip whose case is held out, and one the pre-registration treats as new", () => {
    const heldId = set.cases.find((c) => splitOf(c) === "heldout")?.id ?? "";
    const held = set.cases.find((c) => c.id === heldId);
    const first = chips.chips[0];
    if (!first || !held) throw new Error("fixture");
    const bad = { ...chips, chips: [{ ...first, id: heldId }, ...chips.chips.slice(1)] };
    expect(checkChips(bad, set).some((p) => p.includes("a chip must be a tuning case"))).toBe(true);
    const tuningChipId = first.id;
    const prereg = { ...makePreregistration(set, Buffer.from(rawText), new Date()) };
    prereg.case_ids = prereg.case_ids.filter((id) => id !== tuningChipId);
    expect(checkChips(chips, set, splitterFor(prereg)).some((p) => p.startsWith(`${tuningChipId}: a chip must be`))).toBe(true);
  });

  it("refuses a URL that is both confirmed and rejected", () => {
    const u = "https://example.com/a.jpg";
    const r = GoldenSet.safeParse({
      ...raw,
      cases: raw.cases.map((c, j) => {
        const sc = (c as { scoring: Record<string, unknown> }).scoring;
        return j === 0 ? { ...c, scoring: { ...sc, confirmed_older_copies: [u], rejected_copies: [u] } } : c;
      }),
    });
    expect(r.success).toBe(false);
  });
});

describe("selection and the held-out guard", () => {
  it("runs tuning cases only by default", () => {
    const picked = selectCases(set);
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((c) => splitOf(c) === "tuning")).toBe(true);
  });

  it("needs --split heldout and --heldout-final together", () => {
    expect(() => selectCases(set, { split: "heldout" })).toThrow(/--heldout-final/);
    expect(() => selectCases(set, { heldoutFinal: true })).toThrow(/only goes with --split heldout/);
    const held = selectCases(set, { split: "heldout", heldoutFinal: true });
    expect(held.length).toBeGreaterThan(0);
    expect(held.every((c) => splitOf(c) === "heldout")).toBe(true);
  });

  it("refuses --only together with --heldout-final, so a smoke test cannot become the counted run", () => {
    const id = set.cases.find((c) => splitOf(c) === "heldout")?.id ?? "";
    expect(() => selectCases(set, { split: "heldout", heldoutFinal: true, only: [id] })).toThrow(/--only cannot be used with --heldout-final/);
    expect(() => selectCases(set, { split: "heldout", only: [id] })).toThrow(/--heldout-final/);
  });

  it("refuses --only on a held-out id in a tuning run instead of skipping it", () => {
    const held = set.cases.find((c) => splitOf(c) === "heldout");
    expect(() => selectCases(set, { only: [held?.id ?? ""] })).toThrow(/not in the tuning split/);
    expect(() => selectCases(set, { only: ["no-such-case"] })).toThrow(/unknown case ids/);
  });
});

describe("ledger, pre-registration and the run guards", () => {
  const prereg = () => makePreregistration(set, Buffer.from(rawText), new Date("2026-12-08T00:00:00Z"));
  const emptyLedger = (path: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ version: 1, first_live_run_id: null, entries: [] })}\n`);
  };
  const opts = (dir: string, extra: Partial<Parameters<typeof runGolden>[0]> = {}): Parameters<typeof runGolden>[0] => {
    const ledgerPath = join(dir, "out", "heldout-ledger.json");
    emptyLedger(ledgerPath);
    return {
      set,
      goldenSetPath: GOLDEN_SET_PATH,
      maxTolerance: 7,
      timeoutMs: 5000,
      outDir: join(dir, "out"),
      ledgerPath,
      prereg: prereg(),
      dirtyPaths: () => [],
      live: false,
      createTrace: async () => async () => fixture,
      gitSha: () => "abc123",
      log: () => {},
      ...extra,
    };
  };
  const held = { split: "heldout", heldoutFinal: true } as const;
  const heldId = () => set.cases.find((c) => splitOf(c) === "heldout")?.id ?? "";

  it("writes the entry before the first case starts, so an aborted run is still recorded", async () => {
    const dir = tmp();
    let seenAtFirstCase: unknown[] | null = null;
    const base = opts(dir, {
      ...held,
      createTrace: async () => async () => {
        seenAtFirstCase ??= readLedger(base.ledgerPath).entries;
        throw new Error("aborted mid-run");
      },
    });
    const report = await runGolden(base);
    expect(seenAtFirstCase).not.toBeNull();
    const [entry] = seenAtFirstCase as unknown as HeldoutEntry[];
    expect(entry).toMatchObject({
      kind: "heldout",
      run_id: report.run_id,
      git_sha: "abc123",
      dirty: false,
      golden_set_sha256: sha256(rawText),
      case_ids: set.cases.filter((c) => splitOf(c) === "heldout").map((c) => c.id),
      mode: "rehearsal",
      tolerance_days: 7,
      timeout_ms: 5000,
      only: null,
    });
    expect(Date.parse(entry?.started_at ?? "")).not.toBeNaN();
    expect(readFileSync(join(dir, "out", `${report.run_id}.md`), "utf8")).toMatch(/Held-out ledger: 1 held-out run /);
  });

  it("marks a live held-out run live and records it as the first live run", async () => {
    const dir = tmp();
    const base = opts(dir, { ...held, live: true });
    const report = await runGolden(base);
    const ledger = readLedger(base.ledgerPath);
    expect(ledger.entries[0]).toMatchObject({ mode: "live" });
    expect(ledger.first_live_run_id).toBe(report.run_id);
    expect(report.run_label).toBe("Counted run (first live held-out run)");
  });

  it("labels the second live held-out run a repeat, above the rates", async () => {
    const dir = tmp();
    const base = opts(dir, { ...held, live: true });
    const first = await runGolden(base);
    await new Promise((r) => setTimeout(r, 1100)); // run ids are per second
    const second = await runGolden(base);
    expect(second.run_label).toBe(`Repeat #1 (not the counted result; the counted run is ${first.run_id})`);
    const md = readFileSync(join(dir, "out", `${second.run_id}.md`), "utf8");
    expect(md).toContain("**Repeat #1");
    expect(md.indexOf("**Repeat #1")).toBeLessThan(md.indexOf("TP / FN / FP"));
    const ledger = readLedger(base.ledgerPath);
    expect(ledger.first_live_run_id).toBe(first.run_id);
    expect(runLabel(ledger, first.run_id)).toBe("Counted run (first live held-out run)");
  });

  it("never truncates: a second run appends and the first entry is unchanged", async () => {
    const dir = tmp();
    const base = opts(dir, { ...held });
    const first = await runGolden(base);
    const after1 = readFileSync(base.ledgerPath, "utf8");
    await new Promise((r) => setTimeout(r, 1100));
    const second = await runGolden(base);
    const entries = readLedger(base.ledgerPath).entries;
    expect(entries.map((e) => e.run_id)).toEqual([first.run_id, second.run_id]);
    expect(JSON.stringify(entries[0])).toBe(JSON.stringify(JSON.parse(after1).entries[0]));
    expect(second.heldout_ledger_runs).toBe(2);
  });

  it("refuses a missing ledger, before any case runs, and never recreates it", async () => {
    const dir = tmp();
    const base = opts(dir);
    rmSync(base.ledgerPath);
    let ran = false;
    await expect(runGolden({ ...base, createTrace: async () => async () => ((ran = true), fixture) })).rejects.toThrow(/is missing.*tracked in git/);
    expect(ran).toBe(false);
    expect(existsSync(base.ledgerPath)).toBe(false);
  });

  it("refuses to overwrite a ledger it cannot read", () => {
    const dir = tmp();
    const path = join(dir, "heldout-ledger.json");
    writeFileSync(path, "not json");
    const entry: HeldoutEntry = { kind: "heldout", run_id: "x", started_at: "x", git_sha: null, dirty: false, golden_set_sha256: "x", case_ids: [], mode: "live", tolerance_days: 7, timeout_ms: 1, only: null };
    expect(() => appendLedger(path, entry)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("not json");
  });

  it("does not touch the ledger for a tuning run, and runs no held-out case", async () => {
    const dir = tmp();
    const base = opts(dir, { prereg: null });
    const before = readFileSync(base.ledgerPath, "utf8");
    const report = await runGolden(base);
    expect(readFileSync(base.ledgerPath, "utf8")).toBe(before);
    expect(report.cases.every((c) => c.split === "tuning")).toBe(true);
    expect(report.heldout_ledger_runs).toBe(0);
    expect(report.run_label).toBeNull();
  });

  it("does not run, or write a ledger entry, when the guard refuses", async () => {
    const dir = tmp();
    const base = opts(dir, { split: "heldout" });
    const before = readFileSync(base.ledgerPath, "utf8");
    await expect(runGolden(base)).rejects.toThrow(/--heldout-final/);
    expect(readFileSync(base.ledgerPath, "utf8")).toBe(before);
  });

  it("refuses a held-out run with no pre-registration, but runs tuning without one", async () => {
    const dir = tmp();
    const base = opts(dir, { ...held, prereg: null });
    await expect(runGolden(base)).rejects.toThrow(/npm run preregister/);
    expect(readLedger(base.ledgerPath).entries).toEqual([]);
    await expect(runGolden({ ...base, split: undefined, heldoutFinal: undefined, only: undefined })).resolves.toBeTruthy();
  });

  it("refuses a held-out run when a pre-registered held-out id is gone or the salt differs", async () => {
    const dir = tmp();
    const base = opts(dir);
    const gone = set.cases.find((c) => splitOf(c) === "heldout")?.id ?? "";
    const pruned = { ...set, cases: set.cases.filter((c) => c.id !== gone) };
    await expect(runGolden({ ...base, ...held, set: pruned })).rejects.toThrow(new RegExp(`${gone} is gone from the set`));
    const renamed = { ...set, cases: set.cases.map((c) => (c.id === gone ? { ...c, id: `${gone}-v2` } : c)) };
    expect(preregistrationProblems(renamed, prereg()).join()).toMatch(/gone from the set/);
    expect(preregistrationProblems(set, { ...prereg(), salt: "other:" }).join()).toMatch(/salt changed/);
    expect(preregistrationProblems(set, { ...prereg(), heldout_ids: [...prereg().heldout_ids, "x"] }).join()).toMatch(/own hash/);
    expect(preregistrationProblems(set, prereg())).toEqual([]);
    expect(readLedger(base.ledgerPath).entries).toEqual([]);
  });

  it("holds out an id the pre-registration never listed, in every run", async () => {
    const p = prereg();
    const extra = set.cases.find((c) => splitOf(c) === "tuning");
    if (!extra) throw new Error("fixture");
    p.case_ids = p.case_ids.filter((id) => id !== extra.id);
    const splitter = splitterFor(p);
    expect(splitter(extra)).toBe("heldout");
    expect(selectCases(set, { splitter }).some((c) => c.id === extra.id)).toBe(false);
    expect(selectCases(set, { split: "heldout", heldoutFinal: true, splitter }).some((c) => c.id === extra.id)).toBe(true);
    expect(preregistrationProblems(set, p)).toEqual([]);
  });

  it("refuses a held-out run with --only before anything is written", async () => {
    const dir = tmp();
    const base = opts(dir, { ...held, only: [heldId()] });
    await expect(runGolden(base)).rejects.toThrow(/--only cannot be used/);
    expect(readLedger(base.ledgerPath).entries).toEqual([]);
  });

  it("keeps a pre-registered held-out id held out after a salt change, and refuses even a tuning run", async () => {
    const p = prereg();
    const registered = p.heldout_ids[0] ?? "";
    // A salt that would hash this id into tuning: the registered list must still win.
    const splitter = splitterFor({ ...p, salt: "other-salt:" });
    expect(splitter({ id: registered })).toBe("heldout");
    expect(splitter({ id: "a-brand-new-case-id" })).toBe("heldout");
    const tuningId = p.case_ids.find((id) => !p.heldout_ids.includes(id)) ?? "";
    expect(splitter({ id: tuningId })).toBe(splitOf({ id: tuningId }));
    const dir = tmp();
    const base = opts(dir, { prereg: { ...p, salt: "other-salt:" } });
    let ran = false;
    await expect(runGolden({ ...base, createTrace: async () => async () => ((ran = true), fixture) })).rejects.toThrow(/tuning run refused[\s\S]*salt changed/);
    expect(ran).toBe(false);
  });

  it("checks the pre-registration on a tuning run too, and lets a tuning run pass without one", async () => {
    const dir = tmp();
    const pruned = { ...set, cases: set.cases.filter((c) => c.id !== prereg().heldout_ids[0]) };
    await expect(runGolden({ ...opts(dir), set: pruned })).rejects.toThrow(/gone from the set/);
    await expect(runGolden(opts(tmp(), { prereg: null }))).resolves.toBeTruthy();
  });

  it("refuses a held-out run on a dirty tree and records nothing", async () => {
    const dir = tmp();
    const base = opts(dir, { ...held, dirtyPaths: () => [" M core/src/score.ts"] });
    await expect(runGolden(base)).rejects.toThrow(/uncommitted changes[\s\S]*core\/src\/score\.ts/);
    expect(readLedger(base.ledgerPath).entries).toEqual([]);
  });
});

describe("rescore", () => {
  it("re-applies review lists to stored receipts, offline, and appends a rescore entry", async () => {
    const dir = tmp();
    const outDir = join(dir, "out");
    mkdirSync(outDir, { recursive: true });
    const ledgerPath = join(outDir, "heldout-ledger.json");
    writeFileSync(ledgerPath, JSON.stringify({ version: 1, first_live_run_id: null, entries: [] }));
    const target = set.cases.find((c) => splitOf(c) === "heldout" && c.scoring.kind === "exact" && c.trace_input.kind !== "text") ?? set.cases[0];
    if (!target) throw new Error("fixture");
    const url = "https://example.com/found-copy.jpg";
    const verdictReceipt = withHeadwater(live, { posted_at: target.scoring.target_date.slice(0, 10) + "T00:00:00Z", url });
    const prereg = makePreregistration(set, Buffer.from(rawText), new Date());
    const base = {
      set, goldenSetPath: GOLDEN_SET_PATH, maxTolerance: 7, timeoutMs: 5000, outDir, ledgerPath, prereg, dirtyPaths: () => [] as string[],
      live: true, gitSha: () => "sha1", log: () => {}, split: "heldout" as const, heldoutFinal: true,
      createTrace: async () => async () => verdictReceipt,
    };
    const run = await runGolden(base);
    expect(run.summary.confusion?.heldout?.overall.precision).toBeNull();
    expect(run.summary.unreviewed_hits.length + run.summary.failures.length + run.summary.review.length).toBeGreaterThan(0);

    const storedPath = join(outDir, `${run.run_id}.json`);
    const stored = JSON.parse(readFileSync(storedPath, "utf8")) as { cases: { id: string; media_type: string }[] };
    for (const sc of stored.cases) sc.media_type = "video";
    writeFileSync(storedPath, JSON.stringify(stored));

    const reviewed = { ...set, cases: set.cases.map((c) => (c.id === target.id ? { ...c, scoring: { ...c.scoring, rejected_copies: [url] } } : c)) };
    const before = readFileSync(ledgerPath, "utf8");
    const out = rescoreRun({ runId: run.run_id, set: reviewed, goldenSetPath: GOLDEN_SET_PATH, outDir, ledgerPath, prereg, dirtyPaths: () => [], gitSha: () => "sha2" });
    expect(out.results.find((r) => r.id === target.id)?.score?.outcome).toBe("false_match");
    expect(out.results.every((r) => r.media_type === set.cases.find((c) => c.id === r.id)?.media.type)).toBe(true);
    const ledger = readLedger(ledgerPath);
    expect(ledger.entries).toHaveLength(2);
    expect(ledger.entries[1]).toMatchObject({ kind: "rescore", rescored_run_id: run.run_id, git_sha: "sha2" });
    expect(JSON.stringify(ledger.entries[0])).toBe(JSON.stringify(JSON.parse(before).entries[0]));
    expect(ledger.first_live_run_id).toBe(run.run_id);
    expect(readFileSync(out.mdPath, "utf8")).toMatch(/Rescore of .*Original: Counted run/);
  });

  it("refuses a held-out rescore on a dirty tree", () => {
    const dir = tmp();
    const outDir = join(dir, "out");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "r.json"), JSON.stringify({ split: "heldout", tolerance_days: 7, cases: [] }));
    expect(() =>
      rescoreRun({ runId: "r", set, goldenSetPath: GOLDEN_SET_PATH, outDir, ledgerPath: join(outDir, "l.json"), prereg: makePreregistration(set, Buffer.from(rawText), new Date()), dirtyPaths: () => ["?? x"], gitSha: () => null }),
    ).toThrow(/commit the review lists/);
  });
});

describe("fingerprint", () => {
  it("is deterministic and lists the sorted held-out ids with their hash", () => {
    const a = fingerprint(set, Buffer.from(rawText));
    expect(fingerprint(set, Buffer.from(rawText))).toEqual(a);
    expect(a.salt).toBe(SPLIT_SALT);
    expect(a.golden_set_sha256).toBe(sha256(rawText));
    expect(a.heldout_ids).toEqual([...a.heldout_ids].sort());
    expect(a.heldout_ids).toEqual(set.cases.filter((c) => splitOf(c) === "heldout").map((c) => c.id).sort());
    expect(a.heldout_ids_sha256).toBe(sha256(a.heldout_ids.join("\n")));
    expect(a.heldout_count).toBe(a.heldout_ids.length);
  });

  it("changes when a case is added after the first live run", () => {
    const base = fingerprint(set, Buffer.from(rawText));
    const target = set.cases.find((c) => splitOf(c) === "tuning");
    const flipped = { ...set, cases: set.cases.map((c) => (c.id === target?.id ? { ...c, added_after_first_live_run: true } : c)) };
    const after = fingerprint(flipped, Buffer.from(rawText));
    expect(after.heldout_ids).toContain(target?.id);
    expect(after.heldout_ids_sha256).not.toBe(base.heldout_ids_sha256);
  });

  it("counts cases per split and category", () => {
    const t = splitTable(set.cases);
    expect(t.totals.tuning + t.totals.heldout).toBe(set.cases.length);
    expect(t.rows.reduce((n, r) => n + r.tuning + r.heldout, 0)).toBe(set.cases.length);
  });
});

describe("liveness", () => {
  it("parses a liveness record and rejects an unknown method or status", () => {
    const ok = { checked_at_pt: "2026-12-07 09:00 PT", method: "x_oembed", status: "live" };
    expect(Liveness.safeParse(ok).success).toBe(true);
    expect(Liveness.safeParse({ ...ok, method: "scrape" }).success).toBe(false);
    expect(Liveness.safeParse({ ...ok, status: "maybe" }).success).toBe(false);
  });

  it("counts covered-platform origins as live, gone and unknown", () => {
    const mk = (platform: "x" | "facebook", liveness?: { status: "live" | "gone" | "unknown" }) =>
      makeCase({}, {
        expected_earliest: { platform, ...(liveness ? { liveness: { checked_at_pt: "t", method: "http_get", ...liveness } } : {}) },
        earliest_on_covered_platforms: null,
      } as never);
    const counts = livenessCounts([mk("x", { status: "live" }), mk("x", { status: "gone" }), mk("x", { status: "unknown" }), mk("x"), mk("facebook", { status: "live" })]);
    expect(counts).toEqual({ origins: 4, live: 1, gone: 1, unknown: 2, unrecorded: 1 });
  });
});

describe("wilson interval", () => {
  it("matches known values", () => {
    expect(wilson(8, 10)).toMatchObject({ rate: 0.8, ci_low: 0.49, ci_high: 0.943 });
    expect(wilson(0, 5)).toMatchObject({ rate: 0, ci_low: 0, ci_high: 0.434 });
    expect(wilson(5, 5)).toMatchObject({ rate: 1, ci_low: 0.566, ci_high: 1 });
    expect(wilson(1, 2)).toMatchObject({ ci_low: 0.095, ci_high: 0.905 });
  });

  it("is undefined, never 0%, when n is 0", () => {
    expect(wilson(0, 0)).toEqual({ k: 0, n: 0, rate: null, ci_low: null, ci_high: null });
    expect(formatProportion(wilson(0, 0))).toBe("0/0 = not defined (n = 0)");
  });

  it("always prints n and the interval with a percentage", () => {
    expect(formatProportion(wilson(8, 10))).toBe("8/10 = 80.0% (95% CI 49.0% to 94.3%)");
  });
});

describe("false match and pending review", () => {
  const url = "https://example.com/wrong-copy.jpg";
  const copy = (extra: Record<string, unknown>) => makeCase({ ...extra });

  it("scores a verified headwater listed in rejected_copies as false_match, not hit", () => {
    const r = withHeadwater(live, { posted_at: "2026-02-04T00:00:00Z", url });
    expect(scoreCase(copy({}), r, 7).outcome).toBe("hit");
    const s = scoreCase(copy({ rejected_copies: [url + "/"] }), r, 7);
    expect(s.outcome).toBe("false_match");
    expect(s.reason).toMatch(/rejected_copies/);
  });

  it("keeps an older, unreviewed verified copy at review until a human files it", () => {
    const r = withHeadwater(live, { posted_at: "2026-01-01T00:00:00Z", url });
    expect(scoreCase(copy({}), r, 7).outcome).toBe("review");
    expect(scoreCase(copy({ confirmed_older_copies: [url] }), r, 7).outcome).toBe("hit");
    expect(scoreCase(copy({ rejected_copies: [url] }), r, 7).outcome).toBe("false_match");
  });
});

describe("confusion summary", () => {
  const row = (id: string, outcome: Outcome | "error", extra: Partial<CaseResult> = {}): CaseResult => ({
    id,
    split: "tuning",
    category: "recycled_old_photo",
    kind: "exact",
    input_kind: "post_url",
    media_type: "image",
    status: outcome === "error" ? "error" : "done",
    score:
      outcome === "error"
        ? null
        : {
            outcome,
            reason: `why ${id}`,
            headwater_state: "result",
            found: { url: `https://example.com/${id}`, posted_at: "2026-02-01T00:00:00Z", platform: "x", subnet: "desearch", call_id: "c", raw_response_url: "r", match_method: "orb_ransac", verified: true },
            gap_days: 0,
            gap_from_input_days: 1,
            deadline_at: null,
            not_covered_named: null,
            reviewed: outcome === "hit" || outcome === "false_match",
            copies: { compared: 0, not_compared: 0, verified: 0 },
          },
    latency_ms: 1000,
    receipt_mode: live.mode,
    timings: live.timings,
    cost: null,
    drift: null,
    error: outcome === "error" ? "timeout: no receipt" : null,
    receipt: live,
    ...extra,
  });
  const neg = (id: string, outcome: Outcome | "error", split: "tuning" | "heldout" = "tuning"): CaseResult =>
    row(id, outcome, { split, kind: "nothing_earlier", category: "negative_proxy" });

  let results: CaseResult[];
  let s: ReturnType<typeof summarize>;
  beforeAll(() => {
  results = [
    row("t1", "hit"),
    row("t2", "hit"),
    row("t3", "miss"),
    row("h1", "hit", { split: "heldout" }),
    row("h2", "error", { split: "heldout" }),
    row("h3", "false_match", { split: "heldout" }),
    row("h4", "review", { split: "heldout" }),
    neg("n1", "pass"),
    neg("n2", "fail"),
    neg("n3", "inconclusive", "heldout"),
    neg("n4", "pass", "heldout"),
    row("t4", "recorded", { kind: "origin_unknown" }),
  ];
  s = summarize(results);
  });

  it("counts TP, FN, false matches and the negative outcomes per split", () => {
    const t = s.confusion?.tuning?.overall;
    expect(t).toMatchObject({ tp: 2, fn: 1, false_match: 0, tn: 1, fp: 1, inconclusive: 0 });
    const h = s.confusion?.heldout?.overall;
    expect(h).toMatchObject({ tp: 1, fn: 1, false_match: 1, tn: 1, fp: 0, inconclusive: 1, pending_review: 1 });
  });

  it("computes recall, precision and negative pass rate with n and intervals", () => {
    const t = s.confusion?.tuning?.overall;
    expect(t?.recall).toEqual(wilson(2, 3));
    expect(t?.precision).toEqual(wilson(2, 2));
    expect(t?.negative_pass_rate).toEqual(wilson(1, 2));
    const h = s.confusion?.heldout?.overall;
    expect(h?.recall).toEqual(wilson(1, 3)); // a wrong match is also a miss of the true earliest copy
    expect(h?.precision).toEqual(wilson(1, 2));
    expect(h?.negative_pass_rate).toEqual(wilson(1, 2)); // inconclusive counts against it
  });

  it("withholds precision while any hit is unreviewed, and lists the hits", () => {
    const five = Array.from({ length: 5 }, (_, i) => row(`u${i}`, "hit"));
    for (const r of five) if (r.score) r.score.reviewed = false;
    const u = summarize(five);
    const g = u.confusion?.tuning?.overall;
    expect(g?.precision).toBeNull();
    expect(g?.unreviewed_hits).toBe(5);
    expect(g?.recall).toEqual(wilson(5, 5));
    expect(u.unreviewed_hits.map((h) => h.id)).toEqual(["u0", "u1", "u2", "u3", "u4"]);
    const md = toMarkdown("r", 7, five, u);
    expect(md).toMatch(/Precision on verified headwaters: not computed, 5 hits unreviewed/);
    expect(md).toMatch(/Recall: 5\/5 = 100\.0% .*; 5 of 5 hits unreviewed/);
    expect(md).toMatch(/Hits no person has reviewed[\s\S]*- u0 \(tuning\): https:\/\/example\.com\/u0/);
    expect(md).not.toMatch(/Precision on verified headwaters: \d/);
  });

  it("splits by category inside each split", () => {
    expect(s.confusion?.tuning?.by_category.negative_proxy).toMatchObject({ tn: 1, fp: 1 });
    expect(s.confusion?.tuning?.by_category.recycled_old_photo).toMatchObject({ tp: 2, fn: 1 });
  });

  it("leaves a review and a recorded case out of every rate", () => {
    expect(s.rates?.positives.scored).toBe(6);
    expect(s.confusion?.heldout?.overall.recall.n).toBe(3);
  });

  it("lists every FN, FP, false match, inconclusive and error by case id with its reason", () => {
    expect(s.failures.map((f) => [f.id, f.kind])).toEqual([
      ["t3", "FN"],
      ["h2", "FN"],
      ["h3", "false_match"],
      ["n2", "FP"],
      ["n3", "inconclusive"],
    ]);
    expect(s.failures.find((f) => f.id === "h2")?.reason).toMatch(/timeout/);
    const md = toMarkdown("r", 7, results, s, { heldout_ledger_runs: 1, split: "heldout" });
    expect(md).toMatch(/- h3 \(heldout, recycled_old_photo\): false_match\. why h3/);
    expect(md).toMatch(/- n2 \(tuning, negative_proxy\): FP\. why n2/);
    expect(md).toMatch(/Pending review.*\n- h4 \(heldout\): https:\/\/example\.com\/h4/);
    expect(md).toMatch(/Recall: 1\/3 = 33\.3% \(95% CI/);
    expect(md).not.toMatch(/Trace hit rate|Honest negatives/);
    expect(md).toMatch(/1 held-out run recorded/);
  });

  it("computes nothing for a rehearsal", () => {
    const rehearsal = summarize([row("a", "hit"), row("b", "miss", { receipt: fixture })]);
    expect(rehearsal.label).toBe("rehearsal");
    expect(rehearsal.rates).toBeNull();
    expect(rehearsal.confusion).toBeNull();
    const md = toMarkdown("r", 7, [row("a", "hit")], rehearsal);
    expect(md).toMatch(/TP \/ FN \/ FP: not computed \(rehearsal\)/);
    expect(md).toMatch(/Latency: not measured \(rehearsal\)/);
    expect(md).toMatch(/Pipeline-check outcomes \(rehearsal, not failures\)/);
    expect(md).not.toMatch(/: (FN|FP|false_match)\./);
    expect(md).not.toMatch(/[0-9] s\b/);
    expect(md).not.toContain("%");
  });
});
