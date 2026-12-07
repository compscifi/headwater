import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BudgetKey, CallBudget } from "./budget.ts";
import type { RawDocument, RawStore } from "./rawStore.ts";
import { redactBody, redactHeaders, redactUrl, scrubSecrets, scrubSecretsDeep, type Redaction } from "./redact.ts";
import { NETUID, type CallOutcome, type CallRecord, type SubnetName } from "./schema.ts";

export type AdapterMode = "live" | "fixture";

/**
 * The fixtures folder next to this package's source, resolved when asked for (never at import time:
 * a bundler rewrites `import.meta.url`, so a bundled caller must pass `fixtureDir` explicitly).
 */
export function defaultFixtureDir(): string {
  // Built with path joins, not `new URL("../fixtures/", import.meta.url)`: a bundler tries to resolve that as a module.
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures") + path.sep;
}

export interface AdapterOptions {
  mode: AdapterMode;
  apiKey?: string | undefined;
  baseUrl?: string;
  timeoutMs?: number;
  /** Retries after a rate-limit answer. 402 and other errors are never retried. */
  maxRetries?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  fixtureDir?: string;
  /** Fixture mode reads `<fixtureDir>/<adapter>/<scenario>.<endpoint>.json`. */
  scenario?: string;
  userAgent?: string;
}

/** Per-receipt context shared by every adapter call. */
export interface CallContext {
  receiptId: string;
  rawStore: RawStore;
  budget: CallBudget;
  newCallId: (subnet: SubnetName) => string;
  onCall?: (call: CallRecord) => void;
  /** Step-level deadline; aborting it ends in-flight calls as timeouts. */
  signal?: AbortSignal;
  now?: () => Date;
}

export interface HttpRequestSpec {
  /** Human label, e.g. `GET /twitter`. */
  endpoint: string;
  budgetKey: BudgetKey;
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Endpoint slug for fixture files, e.g. `twitter`. */
  fixtureName: string;
  /** The values fixture cases match on. */
  fixtureParams: Record<string, unknown>;
  timeoutMs?: number;
}

export interface HttpResult<T = unknown> {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  data: T;
  call: CallRecord;
}

/** Any zod schema (or compatible) used to check a response against its documented shape. */
export interface BodySchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { message: string } };
}

export type AdapterErrorKind =
  | "budget"
  | "timeout"
  | "payment_required"
  | "rate_limited"
  | "http"
  | "network"
  | "schema"
  | "fixture_missing"
  | "disabled"
  /** The step deadline (or the caller's cancel) came first; the request never left. */
  | "not_sent";

export class AdapterCallError extends Error {
  readonly kind: AdapterErrorKind;
  readonly subnet: SubnetName;
  /** Null when no call was made (budget spent, adapter disabled, not sent). */
  readonly call: CallRecord | null;

  constructor(kind: AdapterErrorKind, subnet: SubnetName, message: string, call: CallRecord | null) {
    super(message);
    this.name = "AdapterCallError";
    this.kind = kind;
    this.subnet = subnet;
    this.call = call;
  }
}

const ERROR_KIND: Record<Exclude<CallOutcome, "ok">, AdapterErrorKind> = {
  http_error: "http",
  network_error: "network",
  schema_error: "schema",
  payment_required: "payment_required",
  rate_limited: "rate_limited",
  timeout: "timeout",
  fixture_missing: "fixture_missing",
};

interface FixtureCase {
  match?: Record<string, unknown>;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  timeout?: boolean;
}

interface FixtureFile {
  _fixture_source: string;
  cases: FixtureCase[];
}

/** Human text for an abort reason; trace steps abort with an Error whose message says which deadline passed. */
export function abortReasonText(reason: unknown): string {
  if (reason instanceof Error && reason.name !== "AbortError" && reason.message) return reason.message;
  return "the trace was cancelled";
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function parseBody(text: string, contentType: string | undefined): unknown {
  const trimmed = text.trim();
  if (contentType?.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return text;
    }
  }
  return text;
}

/** Scrubs before truncating, so a key that straddles the cut cannot leave a prefix behind. */
function describeError(body: unknown, secrets: readonly string[]): string {
  let text: string;
  try {
    text = typeof body === "string" ? body : JSON.stringify(body);
  } catch {
    return "unreadable body";
  }
  return scrubSecrets(text, secrets).slice(0, 300);
}

export abstract class SubnetAdapter {
  abstract readonly subnet: SubnetName;
  /** Folder name under fixtures/. */
  abstract readonly fixtureFolder: string;
  protected abstract readonly defaultBaseUrl: string;

  readonly mode: AdapterMode;
  protected readonly options: AdapterOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: AdapterOptions) {
    this.mode = options.mode;
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.sleep = options.sleep ?? defaultSleep;
    if (options.mode === "live" && !options.apiKey) {
      throw new Error(`${this.constructor.name} in live mode needs an API key`);
    }
  }

  get netuid(): number | null {
    return NETUID[this.subnet];
  }

  protected get baseUrl(): string {
    return this.options.baseUrl ?? this.defaultBaseUrl;
  }

  protected abstract authHeaders(apiKey: string): Record<string, string>;

  protected defaultTimeoutMs(): number {
    return this.options.timeoutMs ?? 20_000;
  }

  /** Whether a response means "slow down". Adapters whose API signals this oddly override it. */
  protected isRateLimited(status: number, _body: unknown): boolean {
    return status === 429;
  }

  protected isPaymentRequired(status: number, _body: unknown): boolean {
    return status === 402;
  }

  /** List-price estimate when the response carries no cost. Null means unpriced. */
  protected estimateCostUsd(_spec: HttpRequestSpec, _body: unknown): number | null {
    return null;
  }

  private buildUrl(spec: HttpRequestSpec): string {
    const url = new URL(spec.path, this.baseUrl.endsWith("/") ? this.baseUrl : `${this.baseUrl}/`);
    for (const [name, value] of Object.entries(spec.query ?? {})) {
      if (value === undefined) continue;
      if (Array.isArray(value)) for (const v of value) url.searchParams.append(name, v);
      else url.searchParams.set(name, value);
    }
    return url.toString();
  }

  private retryDelayMs(attempt: number, headers: Record<string, string>, body: unknown): number {
    const max = this.options.backoffMaxMs ?? 8_000;
    const retryAfter = Number(headers["retry-after"]);
    if (Number.isFinite(retryAfter) && retryAfter >= 0) return Math.min(retryAfter * 1000, max);
    const hinted = (body as { rate_limit?: { retry_after_seconds?: unknown } } | null)?.rate_limit
      ?.retry_after_seconds;
    if (typeof hinted === "number" && hinted >= 0) return Math.min(hinted * 1000, max);
    return Math.min((this.options.backoffBaseMs ?? 500) * 2 ** (attempt - 1), max);
  }

  private async loadFixture(spec: HttpRequestSpec): Promise<{ file: FixtureFile; hit: FixtureCase | null; name: string }> {
    const scenario = this.options.scenario ?? "default";
    const name = `${this.fixtureFolder}/${scenario}.${spec.fixtureName}.json`;
    const dir = this.options.fixtureDir ?? defaultFixtureDir();
    let file: FixtureFile;
    try {
      file = JSON.parse(await readFile(path.join(dir, name), "utf8")) as FixtureFile;
    } catch {
      return { file: { _fixture_source: `missing fixture ${name}`, cases: [] }, hit: null, name };
    }
    const hit =
      file.cases.find((c) =>
        Object.entries(c.match ?? {}).every(([k, v]) => sameValue(spec.fixtureParams[k], v)),
      ) ?? null;
    return { file, hit, name };
  }

  protected async send<T>(ctx: CallContext, spec: HttpRequestSpec, schema: BodySchema<T>): Promise<HttpResult<T>> {
    // A call that would start after its step deadline is not made at all: no budget, no raw document, no call record.
    if (ctx.signal?.aborted) {
      throw new AdapterCallError("not_sent", this.subnet, `not sent: ${abortReasonText(ctx.signal.reason)}`, null);
    }
    if (!ctx.budget.take(spec.budgetKey)) {
      throw new AdapterCallError("budget", this.subnet, `call budget for ${spec.budgetKey} is spent`, null);
    }
    const now = ctx.now ?? (() => new Date());
    const callId = ctx.newCallId(this.subnet);
    const startedAt = now();
    const t0 = performance.now();
    const url = this.buildUrl(spec);
    const secretHeaders = this.mode === "live" && this.options.apiKey ? this.authHeaders(this.options.apiKey) : {};
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": this.options.userAgent ?? "headwater-core/0.1",
      ...(spec.body !== undefined ? { "content-type": "application/json" } : {}),
      ...spec.headers,
      ...secretHeaders,
    };
    const secrets = this.options.apiKey ? [this.options.apiKey] : [];
    const redactions: Redaction[] = [];
    const redactedRequest = scrubSecretsDeep(
      {
        method: spec.method,
        url: redactUrl(url, redactions, "request.url"),
        headers: redactHeaders(headers, redactions, "request.headers"),
        body: spec.body === undefined ? null : redactBody(spec.body, redactions, "request.body"),
      },
      secrets,
      redactions,
      "request",
    );

    let status: number | null = null;
    let resHeaders: Record<string, string> = {};
    let body: unknown = null;
    let outcome: CallOutcome = "ok";
    let error: string | null = null;
    let attempts = 0;
    let fixtureSource: string | null = null;
    let fixtureKind: CallRecord["fixture_kind"] = null;

    if (this.mode === "fixture") {
      attempts = 1;
      const { file, hit, name } = await this.loadFixture(spec);
      fixtureSource = `${name}: ${file._fixture_source}`;
      if (!hit) {
        outcome = "fixture_missing";
        error = `no fixture case in ${name} for ${JSON.stringify(spec.fixtureParams)}`;
      } else {
        fixtureKind = /^recorded\b/i.test(file._fixture_source) ? "recorded" : "hand_written";
        if (hit.timeout) {
          outcome = "timeout";
          error = "fixture simulates a timeout";
        } else {
          status = hit.status ?? 200;
          resHeaders = Object.fromEntries(Object.entries(hit.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
          body = hit.body ?? null;
        }
      }
    } else {
      const timeoutMs = spec.timeoutMs ?? this.defaultTimeoutMs();
      const maxRetries = this.options.maxRetries ?? 3;
      for (;;) {
        attempts += 1;
        const timeout = AbortSignal.timeout(timeoutMs);
        const signal = ctx.signal ? AbortSignal.any([timeout, ctx.signal]) : timeout;
        try {
          const res = await this.fetchImpl(url, {
            method: spec.method,
            headers,
            body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
            signal,
          });
          status = res.status;
          resHeaders = headersToRecord(res.headers);
          body = parseBody(await res.text(), resHeaders["content-type"]);
        } catch (err) {
          status = null;
          const elapsed = Math.round(performance.now() - t0);
          if (ctx.signal?.aborted) {
            outcome = "timeout";
            error = `stopped after ${elapsed} ms: ${abortReasonText(ctx.signal.reason)}`;
          } else if (timeout.aborted) {
            outcome = "timeout";
            error = `no answer within ${timeoutMs} ms`;
          } else {
            outcome = "network_error";
            error = scrubSecrets(err instanceof Error ? err.message : String(err), secrets);
          }
          break;
        }
        if (this.isRateLimited(status, body)) {
          if (attempts > maxRetries) break;
          try {
            await this.sleep(this.retryDelayMs(attempts, resHeaders, body), ctx.signal);
          } catch {
            outcome = "rate_limited";
            error = `rate limited, and stopped backing off: ${abortReasonText(ctx.signal?.reason)}`;
            break;
          }
          continue;
        }
        break;
      }
    }

    // Everything below works on the scrubbed response, so parsed data and error text cannot carry a key.
    const safeHeaders = scrubSecretsDeep(resHeaders, secrets);
    body = scrubSecretsDeep(body, secrets, redactions, "response.body");

    let data: T | undefined;
    if (outcome === "ok" && status !== null) {
      if (this.isPaymentRequired(status, body)) {
        outcome = "payment_required";
        error = `out of credits (HTTP ${status}): ${describeError(body, secrets)}`;
      } else if (this.isRateLimited(status, body)) {
        outcome = "rate_limited";
        error = `rate limited after ${attempts} attempt${attempts === 1 ? "" : "s"}: ${describeError(body, secrets)}`;
      } else if (status < 200 || status >= 300) {
        outcome = "http_error";
        error = `HTTP ${status}: ${describeError(body, secrets)}`;
      } else {
        const parsed = schema.safeParse(body);
        if (parsed.success) data = parsed.data;
        else {
          outcome = "schema_error";
          error = `response did not match the documented shape: ${scrubSecrets(parsed.error.message, secrets).slice(0, 300)}`;
        }
      }
    }

    const response =
      status === null
        ? null
        : {
            status,
            headers: scrubSecretsDeep(redactHeaders(resHeaders, redactions, "response.headers"), secrets, redactions, "response.headers"),
            body,
          };
    const rawDoc: RawDocument = {
      call_id: callId,
      receipt_id: ctx.receiptId,
      subnet: this.subnet,
      netuid: this.netuid,
      mode: this.mode,
      fixture_source: fixtureSource,
      recorded_at: now().toISOString(),
      request: redactedRequest,
      response,
      error,
      redactions,
    };
    const { url: rawUrl } = await ctx.rawStore.put(rawDoc);

    const { costUsd, costSource } = this.costOf(spec, safeHeaders, body, outcome);
    const call: CallRecord = {
      call_id: callId,
      subnet: this.subnet,
      netuid: this.netuid,
      endpoint: spec.endpoint,
      request: rawDoc.request,
      http_status: status,
      outcome,
      attempts,
      started_at: startedAt.toISOString(),
      duration_ms: Math.round(performance.now() - t0),
      cost_usd: costUsd,
      cost_source: costSource,
      mode: this.mode,
      fixture_source: fixtureSource,
      fixture_kind: fixtureKind,
      raw_response_url: rawUrl,
      error,
    };
    ctx.onCall?.(call);

    if (outcome !== "ok") {
      throw new AdapterCallError(ERROR_KIND[outcome], this.subnet, error ?? outcome, call);
    }
    return { status: status ?? 0, headers: safeHeaders, body, data: data as T, call };
  }

  /**
   * Live calls: the cost Desearch reports (header, then body), else a list-price estimate.
   * Fixture calls: the same arithmetic on replayed data, labelled `fixture` so it never counts as spend.
   */
  private costOf(
    spec: HttpRequestSpec,
    headers: Record<string, string>,
    body: unknown,
    outcome: CallOutcome,
  ): { costUsd: number | null; costSource: CallRecord["cost_source"] } {
    let costUsd: number | null = null;
    let costSource: CallRecord["cost_source"] = null;
    const headerCost = Number(headers["x-desearch-cost-usd"]);
    const bodyCost = (body as { cost_usd?: unknown } | null)?.cost_usd;
    if (headers["x-desearch-cost-usd"] !== undefined && Number.isFinite(headerCost)) {
      costUsd = headerCost;
      costSource = "x_desearch_cost_usd_header";
    } else if (body && !Array.isArray(body) && typeof bodyCost === "number") {
      costUsd = bodyCost;
      costSource = "body_cost_usd";
    } else if (outcome === "ok") {
      const estimate = this.estimateCostUsd(spec, body);
      if (estimate !== null) {
        costUsd = estimate;
        costSource = "estimate_from_list_price";
      }
    }
    if (this.mode === "fixture" && costUsd !== null) costSource = "fixture";
    return { costUsd, costSource };
  }
}
