import http2 from "node:http2";
import { promisify } from "node:util";
import { brotliDecompress, gunzip, inflate } from "node:zlib";

const decoders: Record<string, (data: Buffer) => Promise<Buffer>> = {
  gzip: promisify(gunzip),
  "x-gzip": promisify(gunzip),
  deflate: promisify(inflate),
  br: promisify(brotliDecompress),
};

async function decode(data: Buffer, encoding: string | null): Promise<Buffer> {
  // Encodings are listed in the order they were applied, so they are undone from the last.
  const applied = (encoding ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => e && e !== "identity");
  for (const name of applied.reverse()) {
    const decoder = decoders[name];
    if (!decoder) throw new Error(`unsupported content-encoding: ${name}`);
    data = await decoder(data);
  }
  return data;
}

/** Sends one request on its own HTTP/2 session and resolves once the whole body has arrived. */
function exchange(url: URL, init: RequestInit, signal: AbortSignal | null): Promise<{ status: number; headers: Headers; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const session = http2.connect(url.origin);
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      // Destroyed on every path: an idle session would keep the process alive.
      session.destroy();
      finish();
    };
    const fail = (err: unknown) => settle(() => reject(err));
    const onAbort = () => fail(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    session.on("error", fail);
    session.on("close", () => fail(new Error("the HTTP/2 session closed before the response finished")));

    const stream = session.request({
      "accept-encoding": "gzip, deflate, br",
      ...Object.fromEntries(new Headers(init.headers)),
      ":method": init.method ?? "GET",
      ":path": `${url.pathname}${url.search}`,
    });
    let status = 0;
    const headers = new Headers();
    const chunks: Buffer[] = [];
    stream.on("response", (received) => {
      status = Number(received[":status"]);
      for (const [name, value] of Object.entries(received)) {
        if (name.startsWith(":") || value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) headers.append(name, String(v));
      }
    });
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("error", fail);
    // A reset stream can also emit "end", so only a clean close counts as a finished response.
    stream.on("close", () => {
      if (status === 0 || stream.rstCode !== http2.constants.NGHTTP2_NO_ERROR || !stream.readableEnded) {
        fail(new Error(`the HTTP/2 stream closed before the response finished (code ${stream.rstCode})`));
      } else settle(() => resolve({ status, headers, body: Buffer.concat(chunks) }));
    });
    stream.end(init.body ?? undefined);
  });
}

/**
 * A `fetch` for servers that only speak HTTP/2, which Node's built-in fetch does not negotiate.
 * Takes a URL and a string body. The body is read in full before it resolves, so `signal` covers the whole
 * exchange. Redirects are returned as they are, never followed.
 */
export const http2Fetch: typeof fetch = async (input, init = {}) => {
  if (input instanceof Request) throw new TypeError("http2Fetch takes a URL, not a Request");
  if (init.body != null && typeof init.body !== "string") throw new TypeError("http2Fetch takes a string body");
  const signal = init.signal ?? null;
  signal?.throwIfAborted();
  const { status, headers, body } = await exchange(new URL(input), init, signal);
  const decoded = await decode(body, headers.get("content-encoding"));
  return new Response(decoded.byteLength > 0 ? new Uint8Array(decoded) : null, { status, headers });
};
