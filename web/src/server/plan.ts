import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import type { TraceInput as CoreInput } from "@headwater/core";

import { chipById, chipRunnable, type ServerChip } from "@/data/chips";
import type { LinkKind } from "@/lib/trace-input";
import type { TraceSource } from "@/lib/trace-events";

import { fixtureDir } from "./paths";

/** What the route read from the request, after validation. Chips are looked up here; the browser sends an id only. */
export type TraceRequest =
  | { kind: "link"; linkKind: LinkKind; url: string }
  | { kind: "upload"; bytes: Uint8Array; mime: string; name: string }
  | { kind: "chip"; id: string };

export type TracePlan =
  | { kind: "unavailable"; reason: string }
  | {
      kind: "run";
      source: TraceSource;
      /** Fixture scenario to replay; absent for a live run. */
      scenario?: string;
      /** For a chip-started live run: what to show in place of the chip's link, which stays server-side. */
      inputLabel?: string;
      input: () => Promise<CoreInput>;
    };

const KEYS = ["DESEARCH_API_KEY", "MACROCOSMOS_API_KEY", "CHUTES_API_KEY"] as const;

/** Live mode needs all three required subnet keys. Switching a deployment to live is setting them. */
export function hasLiveKeys(env: Record<string, string | undefined> = process.env): boolean {
  return KEYS.every((name) => (env[name] ?? "").trim().length > 0);
}

export const SAMPLE_ONLY_REASON =
  "This deployment replays sample subnet data, so a pasted link or image cannot be traced here. Pasting needs live subnet keys. Choose an example to see a full receipt.";

const NOT_LIVE_REASON =
  "This example traces a public post or image, which needs live subnet keys and a live run that has confirmed it. This deployment cannot run it yet; the sample examples replay sample subnet data.";

const DEMO_FRESH = {
  file: "lighthouse.jpg",
  caption: "Evening at the point lighthouse, taken today",
};

const coreKind = { x_post: "x_url", reddit_post: "reddit_url", image_url: "image_url" } as const;

function linkInput(linkKind: LinkKind, url: string): CoreInput {
  return { kind: coreKind[linkKind], url };
}

async function demoInput(scenario: string): Promise<CoreInput> {
  if (scenario === "demo-eiffel") return { kind: "x_url", url: "https://x.com/example_viral/status/1991000000000000001" };
  if (scenario === "demo-fresh") {
    const bytes = new Uint8Array(await readFile(path.join(/* turbopackIgnore: true */ fixtureDir(), "demo-images", DEMO_FRESH.file)));
    return { kind: "image_upload", bytes, mime: "image/jpeg", filename: DEMO_FRESH.file, caption: DEMO_FRESH.caption };
  }
  throw new Error(`unknown demo scenario ${scenario}`);
}

/** Decides what a request means on this deployment: replay a sample, run live, or say plainly that it cannot run. */
export function planTrace(request: TraceRequest, env: Record<string, string | undefined> = process.env, lookup: (id: string) => ServerChip | undefined = chipById): TracePlan {
  const live = hasLiveKeys(env);
  if (request.kind === "chip") {
    const chip = lookup(request.id);
    if (!chip) return { kind: "unavailable", reason: "That example does not exist." };
    if (chip.source === "sample") {
      return { kind: "run", source: "sample", scenario: chip.scenario, input: () => demoInput(chip.scenario) };
    }
    if (!chipRunnable(chip, live)) return { kind: "unavailable", reason: NOT_LIVE_REASON };
    return {
      kind: "run",
      source: "live",
      inputLabel: chip.note,
      input: async () =>
        chip.postedAt && chip.linkKind === "image_url"
          ? { kind: "image_url", url: chip.link, posted_at: chip.postedAt }
          : linkInput(chip.linkKind, chip.link),
    };
  }
  if (!live) return { kind: "unavailable", reason: SAMPLE_ONLY_REASON };
  if (request.kind === "link") return { kind: "run", source: "live", input: async () => linkInput(request.linkKind, request.url) };
  return {
    kind: "run",
    source: "live",
    input: async () => ({ kind: "image_upload", bytes: request.bytes, mime: request.mime, filename: request.name }),
  };
}
