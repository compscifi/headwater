import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { GOLDEN_SET_PATH, loadGoldenSet } from "../src/load.js";
import { appendLedger, fingerprint, livenessCounts, type LedgerEntry, readLedger, selectCases, splitTable } from "../src/protocol.js";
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

describe("demo cases", () => {
  const withDemo = (split: "tuning" | "heldout") => {
    const i = set.cases.findIndex((c) => splitOf(c) === split);
    return GoldenSet.safeParse({ ...raw, cases: raw.cases.map((c, j) => (j === i ? { ...c, demo: true } : c)) });
  };

  it("accepts demo on a tuning case", () => {
    expect(withDemo("tuning").success).toBe(true);
  });

  it("rejects demo on a held-out case", () => {
    const r = withDemo("heldout");
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/demo is not allowed on a held-out case/);
  });

  it("rejects demo on a case that was added after the first live run", () => {
    const i = set.cases.findIndex((c) => splitOf(c) === "tuning");
    const r = GoldenSet.safeParse({ ...raw, cases: raw.cases.map((c, j) => (j === i ? { ...c, demo: true, added_after_first_live_run: true } : c)) });
    expect(r.success).toBe(false);
  });

  it("refuses a URL that is both confirmed and rejected", () => {
    const u = "https://example.com/a.jpg";
    const i = 0;
    const r = GoldenSet.safeParse({
      ...raw,
      cases: raw.cases.map((c, j) => {
        const sc = (c as { scoring: Record<string, unknown> }).scoring;
        return j === i ? { ...c, scoring: { ...sc, confirmed_older_copies: [u], rejected_copies: [u] } } : c;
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

  it("refuses --only on a held-out id in a tuning run instead of skipping it", () => {
    const held = set.cases.find((c) => splitOf(c) === "heldout");
    expect(() => selectCases(set, { only: [held?.id ?? ""] })).toThrow(/not in the tuning split/);
    expect(() => selectCases(set, { only: ["no-such-case"] })).toThrow(/unknown case ids/);
  });
});

describe("ledger", () => {
  const opts = (dir: string, extra: Partial<Parameters<typeof runGolden>[0]> = {}): Parameters<typeof runGolden>[0] => ({
    set,
    goldenSetPath: GOLDEN_SET_PATH,
    maxTolerance: 7,
    timeoutMs: 5000,
    outDir: join(dir, "out"),
    ledgerPath: join(dir, "out", "heldout-ledger.json"),
    live: false,
    createTrace: async () => async () => fixture,
    gitSha: () => "abc123",
    log: () => {},
    ...extra,
  });
  const heldId = () => set.cases.find((c) => splitOf(c) === "heldout")?.id ?? "";

  it("writes the entry before the first case starts, so an aborted run is still recorded", async () => {
    const dir = tmp();
    const ledgerPath = join(dir, "out", "heldout-ledger.json");
    let seenAtFirstCase: LedgerEntry[] | null = null;
    const report = await runGolden(
      opts(dir, {
        split: "heldout",
        heldoutFinal: true,
        only: [heldId()],
        createTrace: async () => async () => {
          seenAtFirstCase ??= readLedger(ledgerPath).entries;
          throw new Error("aborted mid-run");
        },
      }),
    );
    expect(seenAtFirstCase).not.toBeNull();
    const [entry] = seenAtFirstCase as unknown as LedgerEntry[];
    expect(entry).toMatchObject({
      run_id: report.run_id,
      git_sha: "abc123",
      golden_set_sha256: sha256(rawText),
      case_ids: [heldId()],
      mode: "rehearsal",
    });
    expect(Date.parse(entry?.started_at ?? "")).not.toBeNaN();
    expect(readFileSync(join(dir, "out", `${report.run_id}.md`), "utf8")).toMatch(/Held-out ledger: 1 held-out run /);
  });

  it("marks a live held-out run live", async () => {
    const dir = tmp();
    await runGolden(opts(dir, { split: "heldout", heldoutFinal: true, only: [heldId()], live: true }));
    expect(readLedger(join(dir, "out", "heldout-ledger.json")).entries[0]?.mode).toBe("live");
  });

  it("never truncates: a second run appends and the first entry is unchanged", async () => {
    const dir = tmp();
    const base = opts(dir, { split: "heldout", heldoutFinal: true, only: [heldId()] });
    const first = await runGolden(base);
    const after1 = readFileSync(base.ledgerPath, "utf8");
    await new Promise((r) => setTimeout(r, 1100)); // run ids are per second
    const second = await runGolden(base);
    const entries = readLedger(base.ledgerPath).entries;
    expect(entries.map((e) => e.run_id)).toEqual([first.run_id, second.run_id]);
    expect(JSON.stringify(entries[0])).toBe(JSON.stringify(JSON.parse(after1).entries[0]));
    expect(second.heldout_ledger_runs).toBe(2);
  });

  it("refuses to overwrite a ledger it cannot read", () => {
    const dir = tmp();
    const path = join(dir, "heldout-ledger.json");
    writeFileSync(path, "not json");
    expect(() => appendLedger(path, { run_id: "x", started_at: "x", git_sha: null, golden_set_sha256: "x", case_ids: [], mode: "live" })).toThrow();
    expect(readFileSync(path, "utf8")).toBe("not json");
  });

  it("does not touch the ledger for a tuning run, and runs no held-out case", async () => {
    const dir = tmp();
    const base = opts(dir);
    const report = await runGolden(base);
    expect(existsSync(base.ledgerPath)).toBe(false);
    expect(report.cases.every((c) => c.split === "tuning")).toBe(true);
    expect(report.heldout_ledger_runs).toBe(0);
  });

  it("does not run, or write a ledger entry, when the guard refuses", async () => {
    const dir = tmp();
    const base = opts(dir, { split: "heldout" });
    await expect(runGolden(base)).rejects.toThrow(/--heldout-final/);
    expect(existsSync(base.ledgerPath)).toBe(false);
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
    expect(md).toMatch(/1 held-out run recorded/);
  });

  it("computes nothing for a rehearsal", () => {
    const rehearsal = summarize([row("a", "hit"), row("b", "miss", { receipt: fixture })]);
    expect(rehearsal.label).toBe("rehearsal");
    expect(rehearsal.rates).toBeNull();
    expect(rehearsal.confusion).toBeNull();
    const md = toMarkdown("r", 7, [row("a", "hit")], rehearsal);
    expect(md).toMatch(/TP \/ FN \/ FP: not computed \(rehearsal\)/);
    expect(md).not.toContain("%");
  });
});
