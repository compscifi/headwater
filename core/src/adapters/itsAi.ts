import { z } from "zod";
import { SubnetAdapter, type CallContext, type HttpResult } from "../adapter.ts";

/**
 * It's AI, SN32. Shape from the public Postman collection behind https://docs.its-ai.org
 * (https://documenter.gw.postman.com/api/collections/33759613/2sBYArSrc8, fetched 2026-12-06 15:48 PT).
 * API keys are Enterprise-only, so the orchestrator leaves this off unless explicitly enabled.
 * See research/gate0-2026-12-06.md section 4.
 */

export const ITS_AI_MIN_CHARS = 200;

const TextResponse = z.looseObject({
  score: z.number().min(0).max(1),
  ai_percentage: z.number().nullish(),
  probabilities: z
    .looseObject({ ai: z.number(), human: z.number(), ai_low: z.number(), human_low: z.number() })
    .nullish(),
  segments: z.array(z.number()).nullish(),
  report_id: z.string().nullish(),
});
export type ItsAiTextResponse = z.infer<typeof TextResponse>;

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } } | null)?.error?.code;
}

export class ItsAiAdapter extends SubnetAdapter {
  readonly subnet = "its_ai" as const;
  readonly fixtureFolder = "its-ai";
  protected readonly defaultBaseUrl = "https://api.its-ai.org";

  protected authHeaders(apiKey: string): Record<string, string> {
    return { authorization: `APIKey ${apiKey}` };
  }

  protected override defaultTimeoutMs(): number {
    return this.options.timeoutMs ?? 30_000;
  }

  // It's AI signals its per-second limit as 400 validation:rate_limit, not 429.
  protected override isRateLimited(status: number, body: unknown): boolean {
    return status === 429 || (status === 400 && errorCode(body) === "validation:rate_limit");
  }

  // Exhausted word quota is a 403; like a 402 it must not be retried.
  protected override isPaymentRequired(status: number, body: unknown): boolean {
    return status === 402 || (status === 403 && errorCode(body) === "rich_limit:words_limit_reached");
  }

  async scoreText(ctx: CallContext, text: string, target: "viral" | "headwater"): Promise<HttpResult<ItsAiTextResponse>> {
    if (text.length < ITS_AI_MIN_CHARS) {
      throw new Error(`It's AI needs at least ${ITS_AI_MIN_CHARS} characters, got ${text.length}`);
    }
    return this.send(
      ctx,
      {
        endpoint: "POST /api/v2/text",
        budgetKey: "its_ai.text",
        method: "POST",
        path: "api/v2/text",
        body: { text },
        fixtureName: "text",
        fixtureParams: { target },
      },
      TextResponse,
    );
  }
}
