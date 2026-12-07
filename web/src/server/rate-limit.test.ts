import { describe, expect, it } from "vitest";

import { clientIp, createRateLimiter } from "./rate-limit";

describe("createRateLimiter", () => {
  it("allows up to the limit per window, then blocks until the window resets", () => {
    const check = createRateLimiter({ limit: 2, windowMs: 1000 });
    expect(check("a", 0)).toEqual({ allowed: true, remaining: 1 });
    expect(check("a", 10)).toEqual({ allowed: true, remaining: 0 });
    expect(check("a", 20)).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(check("b", 20)).toEqual({ allowed: true, remaining: 1 });
    expect(check("a", 1000)).toEqual({ allowed: true, remaining: 1 });
  });
});

describe("clientIp", () => {
  it("prefers the first x-forwarded-for hop, then x-real-ip", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" }))).toBe("203.0.113.5");
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
