import { AdapterCallError, type CallContext } from "../src/adapter.ts";
import { CallBudget, type BudgetCaps } from "../src/budget.ts";
import { MemoryRawStore } from "../src/rawStore.ts";
import type { CallRecord } from "../src/schema.ts";

export const FIXED_NOW = new Date("2026-12-06T12:00:00Z");

export function makeCtx(overrides: Partial<CallContext> & { caps?: Partial<BudgetCaps> } = {}) {
  const rawStore = new MemoryRawStore();
  const calls: CallRecord[] = [];
  let seq = 0;
  const ctx: CallContext = {
    receiptId: "rcpt_test",
    rawStore,
    budget: new CallBudget(overrides.caps),
    newCallId: (subnet) => `c${String(++seq).padStart(3, "0")}_${subnet}`,
    onCall: (c) => calls.push(c),
    now: () => FIXED_NOW,
    ...overrides,
  };
  return { ctx, rawStore, calls };
}

type Responder = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A fetch stand-in that answers from a list of responders, one per call, and records what it was sent. */
export function scriptedFetch(responders: Responder[]) {
  const seen: { url: string; init: RequestInit }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    const responder = responders[Math.min(seen.length - 1, responders.length - 1)];
    if (!responder) throw new Error("no responder");
    return responder(url, init ?? {});
  }) as typeof fetch;
  return { impl, seen };
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Never answers until aborted, like a subnet that hangs. */
export const hang: Responder = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  });

export async function expectAdapterError(p: Promise<unknown>): Promise<AdapterCallError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AdapterCallError) return err;
    throw err;
  }
  throw new Error("expected an AdapterCallError");
}
