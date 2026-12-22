import { buildWindows, DEFAULT_WINDOW_STEPS_DAYS } from "./dates.ts";
import type { Receipt } from "./schema.ts";
import { amplifiersRow, runAmplifiers, spreadWindowFor } from "./steps/amplifiers.ts";
import { composeHeadwater, composeReceipt } from "./steps/compose.ts";
import { runDescribe } from "./steps/describe.ts";
import { runDrift } from "./steps/drift.ts";
import { runIngest, toReceiptInput } from "./steps/ingest.ts";
import { TraceRun } from "./steps/run.ts";
import { mergeCandidates, runSearch } from "./steps/search.ts";
import { runTextCheck } from "./steps/textCheck.ts";
import type { TraceInput, TraceOptions } from "./steps/types.ts";
import { runVerify, selectCandidates } from "./steps/verify.ts";

export { reasonFor } from "./steps/run.ts";
export { DEFAULT_LIMITS, DEFAULT_STEP_TIMEOUTS_MS } from "./steps/types.ts";
export type { MatcherAnswer, StepName, TraceAdapters, TraceInput, TraceLimits, TraceOptions, VerifyMatch } from "./steps/types.ts";

/**
 * Runs one receipt: Ingest → Describe → (Trace ∥ Amplifiers) → Verify → (Drift ∥ Text check) → Compose.
 * Never throws for a subnet failure or a cancel: every gap becomes an honest row state. It throws only
 * if the composed receipt fails schema validation, which is a bug.
 */
export async function traceReceipt(input: TraceInput, opts: TraceOptions): Promise<Receipt> {
  const run = new TraceRun(opts);
  const receiptInput = toReceiptInput(input);
  run.emit({ type: "receipt_started", receipt_id: run.receiptId, input: receiptInput, at: run.at() });

  const ingest = await runIngest(run, input);
  const { viral, image, caption, reference } = ingest;
  const windows = buildWindows(reference, opts.windowStepsDays ?? DEFAULT_WINDOW_STEPS_DAYS);

  const { describe, chutesFailed } = await runDescribe(run, { image, caption });
  const queryTerms = describe.queries;
  const queries = queryTerms.map((q) => q.join(" "));

  const spreadWindow = spreadWindowFor(reference, run.now());
  const [search, spread] = await Promise.all([
    runSearch(run, { windows, queryTerms, image }),
    runAmplifiers(run, {
      query: queries[0] ?? null,
      hasImage: Boolean(image),
      postedAtKnown: viral.posted_at !== null,
      spreadWindow,
      viralAuthor: viral.author,
      viralKeys: ingest.viralKeys,
    }),
  ]);
  const amplifiers = amplifiersRow(spread, spreadWindow, windows, search.windowCounts);
  run.rowDone("amplifiers", amplifiers);

  const { candidates, relatedOf } = mergeCandidates(search.posts, ingest.viralKeys);
  const selection = selectCandidates(candidates, { reference, hasImage: Boolean(image), maxVerify: run.limits.maxVerify, windows });
  const verify = await runVerify(run, { toCompare: selection.toCompare, image, caption, relatedOf });

  const { headwater, earliest } = composeHeadwater(run, { reference, windows, queryCount: queryTerms.length, search, selection, verify });
  run.rowDone("headwater", headwater);

  run.rowStarted("drift", "What changed in the caption");
  run.rowStarted("text_check", "Does the text read as machine-written");
  const [drift, textCheck] = await Promise.all([
    runDrift(run, { earliest, caption, chutesFailed }),
    runTextCheck(run, { earliest, caption }),
  ]);
  run.rowDone("drift", drift);
  run.rowDone("text_check", textCheck);

  const receipt = composeReceipt(run, {
    input: receiptInput,
    reference,
    windows,
    queries,
    viral,
    describe,
    search,
    candidateCount: candidates.length,
    selection,
    verify,
    headwater,
    drift,
    textCheck,
    amplifiers,
  });
  run.emit({ type: "done", receipt, at: run.at() });
  return receipt;
}
