import { AdapterCallError } from "../adapter.ts";
import { keywordQueries } from "../keywords.ts";
import type { ImageRef } from "../posts.ts";
import { NETUID, type CallRecord, type Describe, type RowState } from "../schema.ts";
import { reasonFor, type TraceRun } from "./run.ts";

/**
 * Chutes reads the image and caption and writes search queries. When it cannot, queries fall back to
 * caption keywords (local, labelled `caption_keywords`), and `chutesFailed` tells drift to skip its call.
 */
export async function runDescribe(
  run: TraceRun,
  subject: { image: ImageRef | null; caption: string | null },
): Promise<{ describe: Describe; chutesFailed: boolean }> {
  const { chutes } = run.adapters;
  const { caption } = subject;
  // A refused download is never forwarded: Chutes reads the caption alone.
  const image = subject.image?.withheld ? null : subject.image;
  const hasSubject = Boolean(image) || Boolean(caption?.trim());
  let chutesFailed = !chutes;
  run.rowStarted("describe", "Reading the image");
  const describe = await run.runStep("describe", async (signal): Promise<Describe> => {
    const base = {
      platform: null,
      subnet: "chutes" as const,
      netuid: NETUID.chutes,
      related_call_ids: [],
      model: chutes?.models.describe ?? null,
      ocr_text: null,
      scene: null,
      entities: [],
    };
    const fallback = (state: RowState, reason: string, call: CallRecord | null): Describe => {
      const queries = caption ? keywordQueries(caption) : [];
      return {
        ...base,
        call_id: call?.call_id ?? null,
        raw_response_url: call?.raw_response_url ?? null,
        state,
        reason,
        queries,
        query_source: queries.length > 0 ? "caption_keywords" : "none",
      };
    };
    if (!hasSubject) return fallback("not_applicable", "There is no image or caption to read", null);
    if (!chutes) return fallback("not_checked", "Chutes (SN64) is not configured", null);
    try {
      const result = await chutes.describe(run.ctxFor(signal), { image, caption });
      return {
        ...base,
        call_id: result.call.call_id,
        raw_response_url: result.call.raw_response_url,
        state: "result",
        reason: null,
        // Asked about a caption alone, the model still describes a picture; that is a guess, so it is dropped.
        ocr_text: image ? result.data.ocr_text : null,
        scene: image ? result.data.scene : null,
        entities: result.data.entities,
        queries: result.data.queries,
        query_source: "chutes",
      };
    } catch (err) {
      chutesFailed = true;
      return fallback("not_checked", reasonFor(err), err instanceof AdapterCallError ? err.call : null);
    }
  });
  if (describe.state === "not_checked" && hasSubject) {
    run.note(
      describe.query_source === "caption_keywords"
        ? `${describe.reason}. Search queries were built from caption keywords alone, and caption drift is skipped.`
        : `${describe.reason}. There is no caption to build queries from, so nothing could be searched.`,
    );
  }
  run.rowDone("describe", describe);
  return { describe, chutesFailed };
}
