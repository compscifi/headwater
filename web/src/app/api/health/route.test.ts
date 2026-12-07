import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

import { GET } from "./route";

const KEYS = ["DESEARCH_API_KEY", "MACROCOSMOS_API_KEY", "CHUTES_API_KEY", "ITSAI_API_KEY"];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/health", () => {
  it("reports dev version and no configured subnets by default", async () => {
    for (const key of KEYS) vi.stubEnv(key, "");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");

    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      version: "dev",
      pipeline: "sample replay",
      mode: "sample",
      subnets: {
        desearch: { configured: false },
        dataUniverse: { configured: false },
        chutes: { configured: false },
        itsAi: { configured: false },
      },
    });
    expect(Number.isNaN(Date.parse(body.time))).toBe(false);
  });

  it("reports which keys are set without echoing their values", async () => {
    vi.stubEnv("DESEARCH_API_KEY", "secret-desearch-value");
    vi.stubEnv("CHUTES_API_KEY", "secret-chutes-value");
    vi.stubEnv("MACROCOSMOS_API_KEY", "   ");
    vi.stubEnv("ITSAI_API_KEY", "");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "0123abc");

    const response = await GET();
    const text = await response.text();
    expect(text).not.toContain("secret-");

    const body = JSON.parse(text);
    expect(body.version).toBe("0123abc");
    expect(body.mode).toBe("sample");
    expect(body.subnets).toEqual({
      desearch: { configured: true },
      dataUniverse: { configured: false },
      chutes: { configured: true },
      itsAi: { configured: false },
    });
  });
});
