import { AdapterCallError } from "../adapter.ts";
import { quoteAppearsIn } from "../quoteCheck.ts";
import { NETUID, type Copy, type Drift } from "../schema.ts";
import { reasonFor, type TraceRun } from "./run.ts";

/**
 * How the caption changed from the headwater to the viral post. Chutes proposes a label and quotes; every
 * quote is checked verbatim locally, and the label is withheld when none of them checks out.
 */
export async function runDrift(
  run: TraceRun,
  d: { earliest: Copy | null; caption: string | null; chutesFailed: boolean },
): Promise<Drift> {
  const { chutes } = run.adapters;
  return run.runStep("drift", async (signal): Promise<Drift> => {
    const base = {
      platform: null,
      subnet: "chutes" as const,
      netuid: NETUID.chutes,
      related_call_ids: [],
      model: chutes?.models.drift ?? null,
      label: null,
      quotes: [],
      call_id: null,
      raw_response_url: null,
    };
    if (!d.earliest) return { ...base, state: "not_applicable", reason: "No earlier copy was found, so there is no first caption to compare" };
    const hwCaption = d.earliest.caption.trim();
    const viralCaption = d.caption?.trim() ?? "";
    if (!hwCaption || !viralCaption) return { ...base, state: "not_applicable", reason: "One of the two posts has no caption" };
    if (!chutes) return { ...base, state: "not_checked", reason: "Chutes (SN64) is not configured" };
    if (d.chutesFailed) return { ...base, state: "not_checked", reason: "Skipped because Chutes (SN64) failed earlier in this receipt" };
    try {
      const result = await chutes.drift(run.ctxFor(signal), { headwater: hwCaption, viral: viralCaption });
      const quotes = result.data.quotes.map((q) => ({
        side: q.side,
        text: q.text,
        verified: quoteAppearsIn(q.text, q.side === "headwater" ? hwCaption : viralCaption),
      }));
      const rejected = quotes.filter((q) => !q.verified).length;
      if (rejected > 0) run.note(`${rejected} ${rejected === 1 ? "quote" : "quotes"} from the drift model did not appear word for word in the caption ${rejected === 1 ? "it was" : "they were"} credited to, so ${rejected === 1 ? "it is" : "they are"} not shown.`);
      const row = { ...base, call_id: result.call.call_id, raw_response_url: result.call.raw_response_url, quotes };
      if (quotes.every((q) => !q.verified)) {
        return { ...row, state: "not_checked", reason: "None of the model's quotes appear verbatim in the captions, so its label is not shown" };
      }
      return { ...row, label: result.data.label, state: "result", reason: null };
    } catch (err) {
      const call = err instanceof AdapterCallError ? err.call : null;
      return { ...base, call_id: call?.call_id ?? null, raw_response_url: call?.raw_response_url ?? null, state: "not_checked", reason: reasonFor(err) };
    }
  });
}
