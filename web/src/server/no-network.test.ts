import { describe, expect, it } from "vitest";

import { CallBudget, DataUniverseAdapter, MemoryRawStore } from "@headwater/core";

import { hasLiveKeys } from "./plan";

describe("the test environment", () => {
  it("has no subnet keys, whatever the shell exports", () => {
    expect(hasLiveKeys()).toBe(false);
  });

  it("cannot reach Data Universe, even with a live adapter and no stub", async () => {
    const adapter = new DataUniverseAdapter({ mode: "live", apiKey: "mc_test_key_123456" });
    const ctx = { receiptId: "r", rawStore: new MemoryRawStore(), budget: new CallBudget(), newCallId: () => "c001" };
    const call = adapter.onDemand(ctx, { source: "X", keywords: ["a"], limit: 1, start_date: "2026-11-01T00:00:00Z", end_date: "2026-11-02T00:00:00Z" });
    await expect(call).rejects.toMatchObject({ kind: "network", message: "tests do not open HTTP/2 connections" });
  });
});
