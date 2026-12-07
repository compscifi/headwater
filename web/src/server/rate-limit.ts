import "server-only";

/**
 * Fixed-window, per-IP limiter held in process memory.
 *
 * Best effort only: on Vercel each function instance has its own memory, cold
 * starts reset it, and concurrent instances do not share counts. It stops a
 * single client hammering one warm instance; a durable limit (KV or Postgres)
 * replaces it if the demo needs a global limit; no new service is signed up for here.
 */
export type RateLimitResult =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number };

type Window = { count: number; resetAt: number };

export function createRateLimiter(options: { limit: number; windowMs: number }) {
  const windows = new Map<string, Window>();

  return function check(key: string, now: number = Date.now()): RateLimitResult {
    if (windows.size > 10_000) {
      for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
    }
    let window = windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + options.windowMs };
      windows.set(key, window);
    }
    if (window.count >= options.limit) {
      return { allowed: false, retryAfterSeconds: Math.ceil((window.resetAt - now) / 1000) };
    }
    window.count += 1;
    return { allowed: true, remaining: options.limit - window.count };
  };
}

/**
 * The caller's address. On Vercel, `x-vercel-forwarded-for` is set by the platform and a client cannot
 * forge it, so it comes first; `x-real-ip` and `x-forwarded-for` are fallbacks for other hosts and tests.
 */
export function clientIp(headers: Headers): string {
  const first = (name: string) => headers.get(name)?.split(",")[0]?.trim();
  return first("x-vercel-forwarded-for") || first("x-real-ip") || first("x-forwarded-for") || "unknown";
}
