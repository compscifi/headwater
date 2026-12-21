import http2, { type IncomingHttpHeaders, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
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

type Route = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * A local HTTP server on every loopback address (IPv4, IPv6 and IPv4-mapped), recording each path it is
 * asked for. Unknown paths answer 200 with an image content type and a secret body, so any request that
 * gets through a guard would succeed and be visible.
 */
export async function loopbackServer(routes: Record<string, Route> = {}) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    const route = routes[req.url ?? ""];
    if (route) return route(req, res);
    res.writeHead(200, { "content-type": "image/png" });
    res.end("INTERNAL-SECRET");
  });
  await new Promise<void>((resolve) => server.listen(0, "::", resolve));
  const { port } = server.address() as AddressInfo;
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return { port, hits, close };
}

type Http2Answer = (stream: ServerHttp2Stream) => void;

/** A local cleartext HTTP/2 server that records each request and answers it with `answer` once its body is in. */
export async function http2Server(answer: Http2Answer) {
  const seen: { headers: IncomingHttpHeaders; body: string }[] = [];
  const sessions = new Set<ServerHttp2Session>();
  const server = http2.createServer();
  server.on("session", (session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
  });
  server.on("stream", (stream, headers) => {
    stream.on("error", () => {});
    let body = "";
    stream.on("data", (chunk) => (body += chunk));
    stream.on("end", () => {
      seen.push({ headers, body });
      answer(stream);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const close = () =>
    new Promise<void>((resolve) => {
      for (const session of sessions) session.destroy();
      server.close(() => resolve());
    });
  return { origin: `http://127.0.0.1:${port}`, seen, sessions, close };
}
