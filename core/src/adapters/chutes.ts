import { z } from "zod";
import { SubnetAdapter, type BodySchema, type CallContext, type HttpRequestSpec, type HttpResult } from "../adapter.ts";
import type { ImageRef } from "../posts.ts";
import { DriftLabel } from "../schema.ts";

/**
 * Chutes, SN64: OpenAI-compatible chat completions at https://llm.chutes.ai/v1.
 * Prices per 1M tokens are copied from the keyless GET /v1/models recorded on 2026-12-06
 * (fixtures/chutes/recorded-2026-12-06.models.json). See research/gate0-2026-12-06.md section 3.
 */

export const DEFAULT_DESCRIBE_MODEL = "Qwen/Qwen3.8-27B-TEE";
export const DEFAULT_DRIFT_MODEL = "google/gemma-4-26B-A4B-it-TEE";

export const CHUTES_PRICES_PER_M: Record<string, { input: number; output: number }> = {
  "Qwen/Qwen3.8-27B-TEE": { input: 0.039, output: 1.25 },
  "google/gemma-4-26B-A4B-it-TEE": { input: 0.04, output: 0.15 },
  "google/gemma-4-31B-turbo-TEE": { input: 0.12, output: 0.37 },
  "thinkingmachines/Inkling-2-Mini-TEE": { input: 0.025, output: 0.1 },
  "Qwen/Qwen4-35B-A3B-TEE": { input: 0.04, output: 0.25 },
};

export const DescribeOutput = z.strictObject({
  ocr_text: z.string(),
  scene: z.string(),
  entities: z.array(z.string()).max(12),
  queries: z.array(z.array(z.string().min(1)).min(2).max(3)).min(3).max(6),
});
export type DescribeOutput = z.infer<typeof DescribeOutput>;

export const DriftOutput = z.strictObject({
  label: DriftLabel,
  quotes: z
    .array(z.strictObject({ side: z.enum(["headwater", "viral"]), text: z.string().min(1) }))
    .min(1)
    .max(6),
});
export type DriftOutput = z.infer<typeof DriftOutput>;

const ChatEnvelope = z.looseObject({
  model: z.string().nullish(),
  choices: z
    .array(z.looseObject({ message: z.looseObject({ content: z.string().nullish() }) }))
    .min(1),
  usage: z.looseObject({ prompt_tokens: z.number(), completion_tokens: z.number() }).nullish(),
});

/** Pulls the JSON object out of a model reply: drops <think> blocks and code fences, nothing else. */
export function extractJson(content: string): unknown {
  const text = content
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  return JSON.parse(text);
}

/** Checks the chat envelope and then the model's JSON, so a malformed answer fails the call as a schema error. */
function chatSchema<T>(inner: z.ZodType<T>): BodySchema<T> {
  return {
    safeParse(value: unknown) {
      const env = ChatEnvelope.safeParse(value);
      if (!env.success) return { success: false, error: { message: `chat envelope: ${env.error.message}` } };
      const content = env.data.choices[0]?.message.content ?? "";
      let json: unknown;
      try {
        json = extractJson(content);
      } catch {
        return { success: false, error: { message: "model reply was not JSON" } };
      }
      const out = inner.safeParse(json);
      if (!out.success) return { success: false, error: { message: `model JSON: ${out.error.message}` } };
      return { success: true, data: out.data };
    },
  };
}

const DESCRIBE_PROMPT = [
  "You help trace where a viral image first appeared. Read the image and the caption, then reply with JSON only.",
  "ocr_text: every piece of text visible in the image, copied exactly; empty string if none.",
  "scene: one plain sentence saying what the image shows.",
  "entities: named people, places, organisations or events that are visible or written in the image or caption (at most 8).",
  "queries: 3 to 6 search queries. Each query is a list of 2 or 3 keywords that an earlier post of this same image would likely contain in its caption. Prefer distinctive nouns, place names and words printed in the image. No hashtags, no quotation marks, no dates.",
].join("\n");

const DRIFT_PROMPT = [
  "Two captions were posted with the same image. HEADWATER is the earliest copy found; VIRAL is the later post.",
  "Label how the claim changed from HEADWATER to VIRAL with exactly one of: same_claim, context_added, context_removed, contradicts.",
  "Then give 1 to 6 quotes that show the change. Each quote names its side and must be copied character for character from that caption: do not paraphrase, fix spelling or join separate fragments.",
  "Reply with JSON only.",
].join("\n");

function imagePart(image: ImageRef): { type: "image_url"; image_url: { url: string } } {
  if (image.bytes) {
    const b64 = Buffer.from(image.bytes).toString("base64");
    return { type: "image_url", image_url: { url: `data:${image.mime ?? "image/jpeg"};base64,${b64}` } };
  }
  if (image.url) return { type: "image_url", image_url: { url: image.url } };
  throw new Error("image needs bytes or a url");
}

export interface ChutesModels {
  describe?: string;
  drift?: string;
}

export class ChutesAdapter extends SubnetAdapter {
  readonly subnet = "chutes" as const;
  readonly fixtureFolder = "chutes";
  protected readonly defaultBaseUrl = "https://llm.chutes.ai/v1";
  readonly models: Required<ChutesModels>;

  constructor(options: ConstructorParameters<typeof SubnetAdapter>[0] & { models?: ChutesModels }) {
    super(options);
    this.models = {
      describe: options.models?.describe ?? DEFAULT_DESCRIBE_MODEL,
      drift: options.models?.drift ?? DEFAULT_DRIFT_MODEL,
    };
  }

  protected authHeaders(apiKey: string): Record<string, string> {
    return { authorization: `Bearer ${apiKey}` };
  }

  protected override defaultTimeoutMs(): number {
    return this.options.timeoutMs ?? 30_000;
  }

  protected override estimateCostUsd(spec: HttpRequestSpec, body: unknown): number | null {
    const model = (spec.body as { model?: string } | undefined)?.model;
    const usage = (body as { usage?: { prompt_tokens?: number; completion_tokens?: number } } | null)?.usage;
    const price = model ? CHUTES_PRICES_PER_M[model] : undefined;
    if (!price || !usage?.prompt_tokens || usage.completion_tokens === undefined) return null;
    return (usage.prompt_tokens * price.input + usage.completion_tokens * price.output) / 1_000_000;
  }

  private async chat<T>(
    ctx: CallContext,
    kind: "describe" | "drift",
    model: string,
    messages: unknown[],
    inner: z.ZodType<T>,
    maxTokens: number,
  ): Promise<HttpResult<T>> {
    const body = {
      model,
      messages,
      temperature: 0,
      seed: 7,
      max_tokens: maxTokens,
      response_format: {
        type: "json_schema",
        json_schema: { name: kind, strict: true, schema: z.toJSONSchema(inner) },
      },
    };
    return this.send(
      ctx,
      {
        endpoint: "POST /v1/chat/completions",
        budgetKey: "chutes.chat",
        method: "POST",
        path: "chat/completions",
        body,
        fixtureName: kind,
        fixtureParams: { model, kind },
      },
      chatSchema(inner),
    );
  }

  /** Vision describe: OCR, scene, entities and keyword queries for the search step. */
  async describe(ctx: CallContext, input: { image: ImageRef | null; caption: string | null }): Promise<HttpResult<DescribeOutput>> {
    const content: unknown[] = [
      { type: "text", text: `${DESCRIBE_PROMPT}\n\nCAPTION:\n${input.caption?.trim() || "(none)"}` },
    ];
    if (input.image) content.push(imagePart(input.image));
    return this.chat(ctx, "describe", this.models.describe, [{ role: "user", content }], DescribeOutput, 1500);
  }

  /** Caption drift: a label plus quoted spans; the orchestrator verifies every quote locally. */
  async drift(ctx: CallContext, input: { headwater: string; viral: string }): Promise<HttpResult<DriftOutput>> {
    const text = `${DRIFT_PROMPT}\n\nHEADWATER:\n${input.headwater}\n\nVIRAL:\n${input.viral}`;
    return this.chat(ctx, "drift", this.models.drift, [{ role: "user", content: text }], DriftOutput, 800);
  }
}
