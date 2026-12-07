import { readFile } from "node:fs/promises";
import { comparePrepared, MatchTimeoutError, prepareImage, type MatchDetails, type MatcherPool, type PreparedImage } from "../src/index.ts";
import { BASES, HARD_NEGATIVES, ORIGINALS_DIR, REAL_POSITIVES, SOURCES } from "./corpus.ts";
import { generatedPath, TEXT_ONLY_POST, TEXT_ONLY_REUPLOAD, textPostThumbPath, TRANSFORMS } from "./make-transforms.ts";

export interface Pair {
  /** Row label in the confusion table. */
  category: string;
  expected: boolean;
  viral: string;
  candidate: string;
}

const original = (slug: string) => `${ORIGINALS_DIR}${slug}.jpg`;
const short = (path: string) => path.split("/").slice(-2).join("/");

/**
 * Positives: every transform against its original in both directions (the
 * altered copy can be the viral post or the earlier find), plus real copies.
 * Negatives: hard same-scene pairs, unrelated originals, every transform
 * against a different original, and shared-chrome pairs (two screenshots
 * with identical UI, two different photos under the identical caption).
 */
export function buildPairs(): Pair[] {
  const pairs: Pair[] = [];
  for (const base of BASES) {
    for (const t of TRANSFORMS) {
      pairs.push({ category: `+ ${t.name}`, expected: true, viral: generatedPath(base, t), candidate: original(base) });
      pairs.push({ category: `+ ${t.name} (reversed)`, expected: true, viral: original(base), candidate: generatedPath(base, t) });
    }
  }
  const dark = TRANSFORMS.find((x) => x.name === "screenshot")!;
  const light = TRANSFORMS.find((x) => x.name === "screenshot-light")!;
  for (const base of BASES) {
    pairs.push({ category: "+ screenshot vs other app's screenshot", expected: true, viral: generatedPath(base, dark), candidate: generatedPath(base, light) });
  }
  for (const [a, b] of REAL_POSITIVES) pairs.push({ category: "+ real copy on Commons", expected: true, viral: original(b), candidate: original(a) });
  pairs.push({ category: "+ real copy on Commons", expected: true, viral: original("eiffel-lightning-scan"), candidate: original("eiffel-lightning-edit") });
  pairs.push({ category: "+ text-only post re-uploaded", expected: true, viral: TEXT_ONLY_REUPLOAD, candidate: TEXT_ONLY_POST });
  pairs.push({ category: "+ text-only post re-uploaded", expected: true, viral: TEXT_ONLY_POST, candidate: TEXT_ONLY_REUPLOAD });

  const related = new Set<string>();
  const key = (a: string, b: string) => [a, b].sort().join("|");
  const eiffel = ["eiffel-lightning", "eiffel-lightning-edit", "eiffel-lightning-scan"];
  for (const a of eiffel) for (const b of eiffel) related.add(key(a, b));
  for (const [a, b] of HARD_NEGATIVES) {
    related.add(key(a, b));
    pairs.push({ category: "- same scene, different photo", expected: false, viral: original(a), candidate: original(b) });
  }
  const slugs = SOURCES.map((s) => s.slug);
  for (let i = 0; i < slugs.length; i++) {
    for (let j = i + 1; j < slugs.length; j++) {
      if (!related.has(key(slugs[i]!, slugs[j]!))) {
        pairs.push({ category: "- unrelated photos", expected: false, viral: original(slugs[i]!), candidate: original(slugs[j]!) });
      }
    }
  }
  BASES.forEach((base, i) => {
    const other = BASES[(i + 1) % BASES.length]!;
    for (const t of TRANSFORMS) {
      pairs.push({ category: "- transform vs other photo", expected: false, viral: generatedPath(base, t), candidate: original(other) });
    }
    pairs.push({ category: "- shared text-post template, other thumbnail", expected: false, viral: textPostThumbPath(base), candidate: textPostThumbPath(other) });
    for (const name of ["screenshot", "screenshot-light", "caption-bar", "chain"]) {
      const t = TRANSFORMS.find((x) => x.name === name)!;
      pairs.push({ category: `- shared ${name.startsWith("screenshot") ? "UI chrome" : "caption text"}`, expected: false, viral: generatedPath(base, t), candidate: generatedPath(other, t) });
    }
  });
  return pairs;
}

interface Paths {
  viral: string;
  candidate: string;
}

export type PairResult<P extends Paths = Pair> = P & { details: MatchDetails };

/** A pair that is reported but not counted (expected null). */
export interface ReportedPair extends Omit<Pair, "expected"> {
  expected: boolean | null;
}

export async function runPairs<P extends Paths>(pairs: P[]): Promise<PairResult<P>[]> {
  const cache = new Map<string, Promise<PreparedImage>>();
  const prepared = (path: string) => {
    let p = cache.get(path);
    if (!p) {
      p = readFile(path).then(prepareImage);
      cache.set(path, p);
    }
    return p;
  };
  const results: PairResult<P>[] = [];
  for (const pair of pairs) {
    const [a, b] = await Promise.all([prepared(pair.viral), prepared(pair.candidate)]);
    const details = await comparePrepared(a, b);
    results.push({ ...pair, viral: short(pair.viral), candidate: short(pair.candidate), details });
  }
  return results;
}

/**
 * Same as runPairs, spread over a worker pool. Evidence is identical; timings
 * are taken under load. A comparison that passes the pool's deadline is
 * counted in `stalls` and run once more.
 */
export async function runPairsPooled<P extends Paths>(pairs: P[], pool: MatcherPool): Promise<{ results: PairResult<P>[]; stalls: string[] }> {
  const cache = new Map<string, Promise<Buffer>>();
  const bytes = (path: string) => {
    let b = cache.get(path);
    if (!b) {
      b = readFile(path);
      cache.set(path, b);
    }
    return b;
  };
  const stalls: string[] = [];
  const results = await Promise.all(
    pairs.map(async (pair) => {
      const [a, b] = await Promise.all([bytes(pair.viral), bytes(pair.candidate)]);
      const details = await pool.verifyMatchDetailed(a, b).catch((err: unknown) => {
        if (!(err instanceof MatchTimeoutError)) throw err;
        stalls.push(`${short(pair.viral)} vs ${short(pair.candidate)}`);
        return pool.verifyMatchDetailed(a, b);
      });
      return { ...pair, viral: short(pair.viral), candidate: short(pair.candidate), details };
    }),
  );
  return { results, stalls };
}
