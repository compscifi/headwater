import "server-only";

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { FixtureKind } from "@/lib/trace-events";

/**
 * How a sample scenario's fixtures were made, read from each file's `_fixture_source` with core's own rule
 * (`recorded …` is a recording; anything else was written by hand). Sent on `receipt_started`, so the page can
 * say what the sample is before the first call comes back, and never has to correct itself.
 */
export async function scenarioFixtureKinds(fixtureDir: string, scenario: string): Promise<FixtureKind[]> {
  const kinds = new Set<FixtureKind>();
  for (const subnet of await readdir(fixtureDir, { withFileTypes: true })) {
    if (!subnet.isDirectory()) continue;
    const dir = path.join(fixtureDir, subnet.name);
    for (const name of await readdir(dir)) {
      if (!name.startsWith(`${scenario}.`) || !name.endsWith(".json")) continue;
      const file: unknown = JSON.parse(await readFile(path.join(dir, name), "utf8"));
      const source = typeof file === "object" && file !== null && "_fixture_source" in file ? file._fixture_source : null;
      if (typeof source === "string") kinds.add(/^recorded\b/i.test(source) ? "recorded" : "hand_written");
    }
  }
  return [...kinds].sort();
}
