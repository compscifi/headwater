import { AdapterCallError } from "../adapter.ts";
import { ITS_AI_MIN_CHARS } from "../adapters/itsAi.ts";
import { NETUID, type Copy, type TextCheck } from "../schema.ts";
import { mapPool, reasonFor, type TraceRun } from "./run.ts";

const ITS_AI_OFF_REASON = "It's AI (SN32) is off: its API needs an Enterprise plan, which this build has not adopted";

/** Whether the viral and headwater captions read as machine-written (It's AI, SN32). Off unless enabled. */
export async function runTextCheck(run: TraceRun, t: { earliest: Copy | null; caption: string | null }): Promise<TextCheck> {
  const { itsAi } = run.adapters;
  return run.runStep("text_check", async (signal): Promise<TextCheck> => {
    const base = { platform: null, subnet: "its_ai" as const, netuid: NETUID.its_ai, related_call_ids: [] as string[] };
    if (!itsAi) {
      return { ...base, call_id: null, raw_response_url: null, state: "not_applicable", reason: run.opts.itsAiOffReason ?? ITS_AI_OFF_REASON, items: [] };
    }
    const targets: { target: "viral" | "headwater"; text: string }[] = [];
    if (t.caption?.trim()) targets.push({ target: "viral", text: t.caption.trim() });
    if (t.earliest?.caption.trim()) targets.push({ target: "headwater", text: t.earliest.caption.trim() });
    const ctx = run.ctxFor(signal);
    const items = await mapPool(targets, 2, async ({ target, text }) => {
      if (text.length < ITS_AI_MIN_CHARS) {
        return { target, chars: text.length, score: null, call_id: null, raw_response_url: null, reason: `Too short to judge (${text.length} characters; It's AI needs ${ITS_AI_MIN_CHARS})` };
      }
      try {
        const res = await itsAi.scoreText(ctx, text, target);
        return { target, chars: text.length, score: res.data.score, call_id: res.call.call_id, raw_response_url: res.call.raw_response_url, reason: null };
      } catch (err) {
        const call = err instanceof AdapterCallError ? err.call : null;
        return { target, chars: text.length, score: null, call_id: call?.call_id ?? null, raw_response_url: call?.raw_response_url ?? null, reason: reasonFor(err) };
      }
    });
    const scored = items.find((i) => i.score !== null);
    if (scored) {
      return {
        ...base,
        call_id: scored.call_id,
        raw_response_url: scored.raw_response_url,
        related_call_ids: items.map((i) => i.call_id).filter((id): id is string => id !== null && id !== scored.call_id),
        state: "result",
        reason: null,
        items,
      };
    }
    const anyCall = items.find((i) => i.call_id);
    return {
      ...base,
      call_id: anyCall?.call_id ?? null,
      raw_response_url: anyCall?.raw_response_url ?? null,
      state: anyCall ? "not_checked" : "not_applicable",
      reason: items.map((i) => `${i.target}: ${i.reason}`).join("; ") || "There is no caption to score",
      items,
    };
  });
}
