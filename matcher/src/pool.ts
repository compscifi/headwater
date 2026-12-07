import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { ImageInputError, MatchTimeoutError } from "./errors.ts";
import type { FetchOptions } from "./fetch.ts";
import { loadBytes, prepareImage, type ImageInput, type PreparedImage } from "./image.ts";
import { TEST_HOOKS } from "./internal.ts";
import { loadOpenCv } from "./opencv.ts";
import { comparePrepared, toEvidence, type MatchDetails, type MatchEvidence } from "./verify.ts";

export interface MatcherPoolOptions {
  /** Worker threads, each with its own OpenCV.js (about 190 MB warm). Default 2. */
  size?: number;
  /** Per-comparison deadline in ms, measured on the calling thread from hand-off to the worker. Default 10 000. */
  deadlineMs?: number;
  /** Tests only: lets the worker run a busy loop on request. */
  [TEST_HOOKS]?: boolean;
}

export interface PoolVerifyOptions extends FetchOptions {
  /** Overrides the pool's deadline for this comparison. */
  deadlineMs?: number;
  /** Aborting drops a queued comparison, or terminates the worker running it. */
  signal?: AbortSignal;
}

export interface MatcherPool {
  readonly size: number;
  /** Same contract as `verifyMatch`, run on a worker thread under a deadline. */
  verifyMatch(viral: ImageInput, candidate: ImageInput, opts?: PoolVerifyOptions): Promise<MatchEvidence>;
  verifyMatchDetailed(viral: ImageInput, candidate: ImageInput, opts?: PoolVerifyOptions): Promise<MatchDetails>;
  /** Rejects queued comparisons and terminates every worker. */
  close(): Promise<void>;
}

/** What the test hooks expose on a pool created with `[TEST_HOOKS]: true`. */
export interface PoolTestHooks {
  /** Runs a busy loop in a worker, under the same deadline and abort rules as a comparison. */
  spin(opts?: { deadlineMs?: number; signal?: AbortSignal }): Promise<never>;
  /** When each terminated worker's thread actually exited (performance.now()). */
  readonly exits: { threadId: number; at: number }[];
  threadIds(): number[];
}

const WORKER_FLAG = "headwaterMatcherWorker";
const DEFAULT_SIZE = 2;
const DEFAULT_DEADLINE_MS = 10_000;
/** A worker that dies before it is ready this many times in a row fails the pool. */
const MAX_START_FAILURES = 3;

type Request = { op: "compare"; viral: Uint8Array; candidate: Uint8Array } | { op: "spin" };
type Reply =
  | { type: "ready" }
  | { type: "start-failed"; message: string }
  | { type: "done"; details: MatchDetails }
  | { type: "failed"; name: string; message: string };

interface Task {
  request: Request;
  deadlineMs: number;
  resolve(details: MatchDetails): void;
  reject(err: Error): void;
  detach(): void;
}

interface Slot {
  worker: Worker;
  ready: boolean;
  task: Task | null;
  timer: NodeJS.Timeout | undefined;
}

/**
 * A pool of worker threads that run the comparison, so a runaway OpenCV.js
 * call cannot block the caller's event loop. Every comparison gets a
 * deadline on the calling thread; when it passes, the worker is terminated
 * and replaced, and the call rejects with `MatchTimeoutError` (an
 * `ImageInputError`: report "could not check", never "not a copy"). URL
 * inputs are fetched on the calling thread, under the same guards as
 * `verifyMatch`. A web route must call the matcher through this pool.
 */
export function createMatcherPool(options: MatcherPoolOptions = {}): MatcherPool & { [TEST_HOOKS]?: PoolTestHooks } {
  const size = Math.max(1, Math.floor(options.size ?? DEFAULT_SIZE));
  const defaultDeadline = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const testHooks = options[TEST_HOOKS] === true;
  const slots: Slot[] = [];
  const queue: Task[] = [];
  const exits: { threadId: number; at: number }[] = [];
  let closed = false;
  let startFailures = 0;
  let broken: Error | null = null;

  const spawn = (): Slot => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { [WORKER_FLAG]: true, testHooks } });
    const slot: Slot = { worker, ready: false, task: null, timer: undefined };
    worker.on("message", (reply: Reply) => onReply(slot, reply));
    worker.on("error", (err: Error) => retire(slot, new ImageInputError(`matcher worker failed: ${err.message}`, { cause: err })));
    worker.on("exit", (code) => retire(slot, new ImageInputError(`matcher worker exited with code ${code}`)));
    return slot;
  };

  const settle = (slot: Slot): Task | null => {
    const task = slot.task;
    slot.task = null;
    clearTimeout(slot.timer);
    slot.timer = undefined;
    task?.detach();
    return task;
  };

  /** Takes the slot's worker out of service, rejects its task and starts a replacement. */
  const retire = (slot: Slot, err: Error): void => {
    const i = slots.indexOf(slot);
    if (i < 0) return;
    const task = settle(slot);
    const { worker } = slot;
    worker.removeAllListeners();
    const threadId = worker.threadId;
    void worker.terminate().then(() => exits.push({ threadId, at: performance.now() }));
    if (!slot.ready) startFailures++;
    task?.reject(err);
    if (closed) {
      slots.splice(i, 1);
      return;
    }
    if (startFailures >= MAX_START_FAILURES) {
      broken = new ImageInputError(`matcher workers fail to start: ${err.message}`, { cause: err });
      slots.splice(i, 1);
      for (const t of queue.splice(0)) t.reject(broken);
      return;
    }
    slots[i] = spawn();
  };

  const onReply = (slot: Slot, reply: Reply): void => {
    if (reply.type === "ready") {
      slot.ready = true;
      startFailures = 0;
    } else if (reply.type === "start-failed") {
      retire(slot, new ImageInputError(`matcher worker could not load OpenCV.js: ${reply.message}`));
      return;
    } else {
      const task = settle(slot);
      if (reply.type === "done") task?.resolve(reply.details);
      else task?.reject(reply.name === "ImageInputError" ? new ImageInputError(reply.message) : new Error(reply.message));
    }
    dispatch();
  };

  const dispatch = (): void => {
    for (const slot of slots) {
      if (!slot.ready || slot.task || queue.length === 0) continue;
      const task = queue.shift()!;
      slot.task = task;
      slot.timer = setTimeout(
        () => retire(slot, new MatchTimeoutError(`comparison passed its ${task.deadlineMs} ms deadline; the worker was terminated`)),
        task.deadlineMs,
      );
      const { request } = task;
      slot.worker.postMessage(request, request.op === "compare" ? [request.viral.buffer as ArrayBuffer, request.candidate.buffer as ArrayBuffer] : []);
    }
  };

  const run = (request: Request, deadlineMs: number, signal: AbortSignal | undefined): Promise<MatchDetails> =>
    new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      if (closed) return reject(new ImageInputError("matcher pool is closed"));
      if (signal?.aborted) return reject(new MatchTimeoutError("comparison aborted", { cause: signal.reason }));
      const onAbort = () => {
        const queued = queue.indexOf(task);
        if (queued >= 0) {
          queue.splice(queued, 1);
          task.detach();
          reject(new MatchTimeoutError("comparison aborted", { cause: signal?.reason }));
          return;
        }
        const slot = slots.find((s) => s.task === task);
        if (slot) retire(slot, new MatchTimeoutError("comparison aborted; the worker was terminated", { cause: signal?.reason }));
      };
      const task: Task = {
        request,
        deadlineMs,
        resolve,
        reject,
        detach: () => signal?.removeEventListener("abort", onAbort),
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(task);
      dispatch();
    });

  const verifyMatchDetailed = async (viral: ImageInput, candidate: ImageInput, opts: PoolVerifyOptions = {}): Promise<MatchDetails> => {
    const { deadlineMs, signal, ...fetchOpts } = opts;
    const [a, b] = await Promise.all([loadBytes(viral, fetchOpts), loadBytes(candidate, fetchOpts)]);
    // Exact-size copies, transferred to the worker; the caller keeps its own buffers.
    return run({ op: "compare", viral: new Uint8Array(a), candidate: new Uint8Array(b) }, deadlineMs ?? defaultDeadline, signal);
  };

  for (let i = 0; i < size; i++) slots.push(spawn());

  const pool: MatcherPool & { [TEST_HOOKS]?: PoolTestHooks } = {
    size,
    verifyMatchDetailed,
    verifyMatch: async (viral, candidate, opts) => toEvidence(await verifyMatchDetailed(viral, candidate, opts)),
    close: async () => {
      closed = true;
      for (const t of queue.splice(0)) t.reject(new ImageInputError("matcher pool is closed"));
      await Promise.all(
        slots.splice(0).map((slot) => {
          settle(slot)?.reject(new ImageInputError("matcher pool is closed"));
          slot.worker.removeAllListeners();
          return slot.worker.terminate();
        }),
      );
    },
  };
  if (testHooks) {
    pool[TEST_HOOKS] = {
      spin: (opts = {}) => run({ op: "spin" }, opts.deadlineMs ?? defaultDeadline, opts.signal) as Promise<never>,
      exits,
      threadIds: () => slots.map((s) => s.worker.threadId),
    };
  }
  return pool;
}

/** Worker side: load OpenCV.js once, then compare on request. Prepared images are cached by content. */
async function serveRequests(port: NonNullable<typeof parentPort>, allowSpin: boolean): Promise<void> {
  try {
    await loadOpenCv();
  } catch (err) {
    port.postMessage({ type: "start-failed", message: (err as Error).message } satisfies Reply);
    return;
  }
  const cache = new Map<string, Promise<PreparedImage>>();
  const prepared = (bytes: Uint8Array): Promise<PreparedImage> => {
    const key = createHash("sha256").update(bytes).digest("hex");
    let p = cache.get(key);
    if (p) cache.delete(key);
    else p = prepareImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    cache.set(key, p);
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
    return p;
  };
  port.on("message", async (req: Request) => {
    if (req.op === "spin") {
      if (allowSpin) for (;;);
      port.postMessage({ type: "failed", name: "Error", message: "spin is a test hook" } satisfies Reply);
      return;
    }
    try {
      const t0 = performance.now();
      const [a, b] = await Promise.all([prepared(req.viral), prepared(req.candidate)]);
      const decode = performance.now() - t0;
      const details = await comparePrepared(a, b);
      details.timings_ms.decode = Math.round(decode * 10) / 10;
      details.timings_ms.total = Math.round((performance.now() - t0) * 10) / 10;
      port.postMessage({ type: "done", details } satisfies Reply);
    } catch (err) {
      const e = err as Error;
      port.postMessage({ type: "failed", name: e instanceof ImageInputError ? "ImageInputError" : "Error", message: e.message } satisfies Reply);
    }
  });
  port.postMessage({ type: "ready" } satisfies Reply);
}

if (!isMainThread && parentPort && (workerData as Record<string, unknown> | null)?.[WORKER_FLAG]) {
  await serveRequests(parentPort, (workerData as { testHooks?: boolean }).testHooks === true);
}
