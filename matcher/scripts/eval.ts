/**
 * Runs the matcher over the whole corpus and prints a confusion table per
 * pair category, per-pair evidence and timings. Writes eval-results.json.
 * Run: npm run eval  (add --pairs to print every pair)
 */
import { writeFile } from "node:fs/promises";
import { MATCH_CONFIG, loadOpenCv, openCvLoadMs } from "../src/index.ts";
import { makeTransforms } from "./make-transforms.ts";
import { buildPairs, runPairs, type PairResult } from "./pairs.ts";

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
    console.log(`  min photometric agreement over keypoint-decided positives: ${Math.min(...orbPos.map((r) => r.details.keypoints.photometric.agreement)).toFixed(3)}   min cells compared: ${Math.min(...orbPos.map((r) => r.details.keypoints.photometric.cellsCompared))}`);
  }
  const negAligned = neg.filter((r) => r.details.keypoints.photometric.cellsCompared > 0);
  if (negAligned.length) {
    console.log(`  max photometric agreement over negatives: ${Math.max(...negAligned.map((r) => r.details.keypoints.photometric.agreement)).toFixed(3)}`);
  }
  const negTop = [...neg].sort((a, b) => b.details.inliers - a.details.inliers).slice(0, 6);
  console.log("  strongest negatives:");
  for (const r of negTop) {
    const k = r.details.keypoints;
    console.log(`    ${r.details.inliers} inliers, ratio ${r.details.inlier_ratio}, spread ${Math.min(k.spreadViral, k.spreadCandidate).toFixed(3)}, cells ${k.photometric.cellsAgreeing}/${k.photometric.cellsCompared} (+${k.photometric.cellsGraphic} graphic), geometry ${k.geometryProblem ?? "ok"}: ${r.viral} vs ${r.candidate}`);
  }
}

async function main(): Promise<void> {
  const t0 = performance.now();
  await loadOpenCv();
  console.log(`config ${MATCH_CONFIG.version}; OpenCV.js load ${openCvLoadMs()?.toFixed(0)} ms (process-warm, after module import)`);
  await makeTransforms();
  const pairs = buildPairs();
  const results = await runPairs(pairs);

  if (process.argv.includes("--pairs")) {
    console.log(`\n${pad("expect", 7)} ${pad("got", 6)} ${padL("pH", 3)} ${padL("dH", 3)} ${padL("inl", 4)} ${padL("ratio", 6)} ${padL("cells", 7)} ${padL("ms", 5)}  pair`);
    for (const r of results) {
      const d = r.details;
      console.log(`${pad(r.expected ? "match" : "differ", 7)} ${pad(d.verified ? "match" : "differ", 6)} ${padL(d.phash_distance, 3)} ${padL(d.dhash_distance, 3)} ${padL(d.inliers, 4)} ${padL(d.inlier_ratio.toFixed(2), 6)} ${padL(`${d.keypoints.photometric.cellsAgreeing}/${d.keypoints.photometric.cellsCompared}`, 7)} ${padL(d.timings_ms.keypoints.toFixed(0), 5)}  ${r.viral} vs ${r.candidate}`);
    }
  }
  printTable(results);
  printMargins(results);

  const wrong = results.filter((r) => r.expected !== r.details.verified);
  const ms = results.map((r) => r.details.timings_ms.keypoints).sort((a, b) => a - b);
  console.log(`\n${results.length} pairs, ${wrong.length} wrong. Keypoint stage per pair: median ${ms[Math.floor(ms.length / 2)]} ms, p95 ${ms[Math.floor(ms.length * 0.95)]} ms, max ${ms[ms.length - 1]} ms. Total ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
  for (const r of wrong) console.log(`  WRONG (${r.category}): ${r.viral} vs ${r.candidate}: ${r.details.reason}`);

  await writeFile(new URL("../eval-results.json", import.meta.url), JSON.stringify(results, null, 1));
  if (wrong.length) process.exitCode = 1;
}

await main();
