/**
 * Runs the matcher over the in-sample corpus and the identical-chrome
 * corpus on a worker pool, and prints a confusion table per pair category,
 * the margins the thresholds sit between, per-pair evidence and timings.
 * Writes eval-results.json. Run: npm run eval  (add --pairs to print every pair)
 */
import { writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { createMatcherPool, MATCH_CONFIG } from "../src/index.ts";
import { chromePairs, makeChrome } from "./chrome.ts";
import { compositePairs, makeComposites } from "./composites.ts";
import { makeTransforms } from "./make-transforms.ts";
import { buildPairs, runPairsPooled, type Pair, type PairResult, type ReportedPair } from "./pairs.ts";
import { platform } from "./platform.ts";

const pad = (s: string | number, n: number) => String(s).padEnd(n);
const padL = (s: string | number, n: number) => String(s).padStart(n);

function stats(xs: number[]): string {
  if (xs.length === 0) return "-";
  const s = [...xs].sort((a, b) => a - b);
  return `${s[0]}..${s[s.length - 1]} (median ${s[Math.floor(s.length / 2)]})`;
}

function printTable(results: PairResult[]): void {
  const cats = [...new Set(results.map((r) => r.category))];
  console.log(`\n${pad("category", 36)} ${padL("n", 3)} ${padL("TP", 3)} ${padL("FN", 3)} ${padL("TN", 3)} ${padL("FP", 3)}  ${pad("pHash", 18)} ${pad("dHash", 18)} ${pad("inliers", 20)} method`);
  for (const cat of cats) {
    const rs = results.filter((r) => r.category === cat);
    const tp = rs.filter((r) => r.expected && r.details.verified).length;
    const fn = rs.filter((r) => r.expected && !r.details.verified).length;
    const tn = rs.filter((r) => !r.expected && !r.details.verified).length;
    const fp = rs.filter((r) => !r.expected && r.details.verified).length;
    const methods = [...new Set(rs.map((r) => r.details.method))].join(",");
    console.log(
      `${pad(cat, 36)} ${padL(rs.length, 3)} ${padL(tp, 3)} ${padL(fn, 3)} ${padL(tn, 3)} ${padL(fp, 3)}  ` +
        `${pad(stats(rs.map((r) => r.details.phash_distance)), 18)} ${pad(stats(rs.map((r) => r.details.dhash_distance)), 18)} ` +
        `${pad(stats(rs.map((r) => r.details.inliers)), 20)} ${methods}`,
    );
  }
}

/** Both directions must pass, so the margins use the weaker direction. */
const weakerAgreement = (r: PairResult) => Math.min(r.details.keypoints.photometric.agreement, r.details.keypoints_reverse.photometric.agreement);

function printMargins(results: PairResult[]): void {
  const pos = results.filter((r) => r.expected);
  const neg = results.filter((r) => !r.expected);
  const orbPos = pos.filter((r) => r.details.method !== "perceptual_hash");
  console.log("\nseparation (what the thresholds sit between):");
  console.log(`  min pHash over negatives: ${Math.min(...neg.map((r) => r.details.phash_distance))}   min dHash over negatives: ${Math.min(...neg.map((r) => r.details.dhash_distance))}`);
  console.log(`  max inliers over negatives: ${Math.max(...neg.map((r) => r.details.inliers))}   max inlier ratio over negatives: ${Math.max(...neg.map((r) => r.details.inlier_ratio)).toFixed(3)}`);
  if (orbPos.length) {
    console.log(`  min inliers over keypoint-decided positives: ${Math.min(...orbPos.map((r) => r.details.inliers))}   min inlier ratio: ${Math.min(...orbPos.map((r) => r.details.inlier_ratio)).toFixed(3)}`);
    console.log(`  min inlier spread over keypoint-decided positives: ${Math.min(...orbPos.map((r) => Math.min(r.details.keypoints.spreadViral, r.details.keypoints.spreadCandidate))).toFixed(3)}`);
    console.log(`  min photometric agreement over keypoint-decided positives: ${Math.min(...orbPos.map(weakerAgreement)).toFixed(3)}   min cells compared: ${Math.min(...orbPos.map((r) => Math.min(r.details.keypoints.photometric.cellsCompared, r.details.keypoints_reverse.photometric.cellsCompared)))}`);
  }
  const photoSpread = (r: PairResult) => {
    const f = r.details.keypoints;
    const b = r.details.keypoints_reverse;
    return Math.max(f.photoSpreadViral, f.photoSpreadCandidate, b.photoSpreadViral, b.photoSpreadCandidate);
  };
  if (orbPos.length) console.log(`  min photo-region spread over keypoint-decided positives: ${Math.min(...orbPos.map(photoSpread)).toFixed(3)}`);
  const negSpread = neg.filter((r) => r.details.reason.includes("the matching area covers too little of the photo"));
  if (negSpread.length) console.log(`  max photo-region spread over negatives stopped only by it: ${Math.max(...negSpread.map(photoSpread)).toFixed(3)} (${negSpread.length} pairs)`);
  const negAligned = neg.filter((r) => r.details.keypoints.photometric.cellsCompared > 0 && r.details.keypoints_reverse.photometric.cellsCompared > 0);
  if (negAligned.length) {
    console.log(`  max photometric agreement over negatives: ${Math.max(...negAligned.map(weakerAgreement)).toFixed(3)}`);
  }
  const negTop = [...neg].sort((a, b) => b.details.inliers - a.details.inliers).slice(0, 6);
  console.log("  strongest negatives:");
  for (const r of negTop) {
    const k = r.details.keypoints;
    console.log(`    ${r.details.inliers} inliers, ratio ${r.details.inlier_ratio}, spread ${Math.min(k.spreadViral, k.spreadCandidate).toFixed(3)}, cells ${k.photometric.cellsAgreeing}/${k.photometric.cellsCompared} (+${k.photometric.cellsGraphic} graphic), geometry ${k.geometryProblem ?? "ok"}: ${r.viral} vs ${r.candidate}`);
  }
}

function printPairs(results: PairResult[]): void {
  console.log(`\n${pad("expect", 7)} ${pad("got", 6)} ${padL("pH", 3)} ${padL("dH", 3)} ${padL("inl", 4)} ${padL("ratio", 6)} ${padL("cells", 7)} ${padL("ms", 5)}  pair`);
  for (const r of results) {
    const d = r.details;
    console.log(`${pad(r.expected ? "match" : "differ", 7)} ${pad(d.verified ? "match" : "differ", 6)} ${padL(d.phash_distance, 3)} ${padL(d.dhash_distance, 3)} ${padL(d.inliers, 4)} ${padL(d.inlier_ratio.toFixed(2), 6)} ${padL(`${d.keypoints.photometric.cellsAgreeing}/${d.keypoints.photometric.cellsCompared}`, 7)} ${padL(d.timings_ms.keypoints.toFixed(0), 5)}  ${r.viral} vs ${r.candidate}`);
  }
}

/** Prints the reported-only rows, then the counted ones as usual. */
function reportMixed(name: string, results: PairResult<ReportedPair>[]): number {
  const counted = results.filter((r): r is PairResult<Pair> => r.expected !== null);
  const wrong = report(name, counted);
  const reported = results.filter((r) => r.expected === null);
  for (const cat of new Set(reported.map((r) => r.category))) {
    const rs = reported.filter((r) => r.category === cat);
    console.log(`  not counted: ${cat.trim()}: verified ${rs.filter((r) => r.details.verified).length}/${rs.length}`);
  }
  return wrong;
}

function report(name: string, results: PairResult[]): number {
  console.log(`\n== ${name} ==`);
  if (process.argv.includes("--pairs")) printPairs(results);
  printTable(results);
  printMargins(results);
  const wrong = results.filter((r) => r.expected !== r.details.verified);
  const tp = results.filter((r) => r.expected && r.details.verified).length;
  const fp = results.filter((r) => !r.expected && r.details.verified).length;
  console.log(`\n${name}: ${results.length} pairs, TP ${tp}, FN ${results.filter((r) => r.expected).length - tp}, TN ${results.filter((r) => !r.expected).length - fp}, FP ${fp}; ${wrong.length} wrong.`);
  for (const r of wrong) console.log(`  WRONG (${r.category}): ${r.viral} vs ${r.candidate}: ${r.details.reason}`);
  return wrong.length;
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const size = Math.max(1, Math.min(8, availableParallelism() - 1));
  console.log(`config ${MATCH_CONFIG.version}; ${platform()}; ${size} workers`);
  await Promise.all([makeTransforms(), makeChrome(), makeComposites()]);
  const pool = createMatcherPool({ size, deadlineMs: 60_000 });
  try {
    const insample = await runPairsPooled(buildPairs(), pool);
    const chrome = await runPairsPooled(chromePairs(), pool);
    const composites = await runPairsPooled(compositePairs(), pool);
    const wrong =
      report("In-sample corpus", insample.results) +
      report("Identical-chrome corpus (in-sample)", chrome.results) +
      reportMixed("Composites, stickers and meme text (in-sample)", composites.results);
    const stalls = [...insample.stalls, ...chrome.stalls, ...composites.stalls];
    const ms = [...insample.results, ...chrome.results, ...composites.results].map((r) => r.details.timings_ms.keypoints).sort((a, b) => a - b);
    console.log(
      `\nKeypoint stage per pair, ${size} workers in parallel: median ${ms[Math.floor(ms.length / 2)]} ms, p95 ${ms[Math.floor(ms.length * 0.95)]} ms, max ${ms[ms.length - 1]} ms. ` +
        `${stalls.length} comparisons passed the 60 s deadline${stalls.length ? ` (${stalls.join("; ")})` : ""}. Total ${((performance.now() - t0) / 1000).toFixed(1)} s.`,
    );
    await writeFile(
      new URL("../eval-results.json", import.meta.url),
      JSON.stringify(
        { config_version: MATCH_CONFIG.version, platform: platform(), stalls, insample: insample.results, chrome: chrome.results, composites: composites.results },
        null,
        1,
      ),
    );
    if (wrong) process.exitCode = 1;
  } finally {
    await pool.close();
  }
}

await main();
