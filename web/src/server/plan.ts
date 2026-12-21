import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import type { TraceInput as CoreInput } from "@headwater/core";

import { chipById, chipRunnable, type ServerChip } from "@/data/chips";
import type { LinkKind } from "@/lib/trace-input";
import type { TraceSource } from "@/lib/trace-events";

import { identifyDemoImage, type SamePicture } from "./demo-images";
import { poolVerifyMatch } from "./matcher";
import { fixtureDir } from "./paths";

/** What the route read from the request, after validation. Chips are looked up here; the browser sends an id only. */
export type TraceRequest =
  | { kind: "link"; linkKind: LinkKind; url: string }
  | { kind: "upload"; bytes: Uint8Array; mime: string; name: string }
  | { kind: "chip"; id: string };

/** Why a request cannot run here. `offline`: it needs live subnet calls. Refusals are answered before any stream starts. */
export type RefusalCode = "offline" | "unconfirmed" | "not_found";

export type TracePlan =
  | { kind: "refused"; code: RefusalCode; reason: string }
  | {
      kind: "run";
      source: TraceSource;
      /** Fixture scenario to replay; absent for a live run. */
      scenario?: string;
      /** For a chip-started live run: what to show in place of the chip's link, which stays server-side. */
      inputLabel?: string;
      /** One quiet line the receipt shows from the first frame, e.g. why an upload runs an example's offline trace. */
      note?: string;
      input: () => Promise<CoreInput>;
    };

const KEYS = ["DESEARCH_API_KEY", "MACROCOSMOS_API_KEY", "CHUTES_API_KEY"] as const;

/** Live mode needs all three required subnet keys. Switching a deployment to live is setting them. */
export function hasLiveKeys(env: Record<string, string | undefined> = process.env): boolean {
  return KEYS.every((name) => (env[name] ?? "").trim().length > 0);
}

export const OFFLINE_LINK_REASON =
  "Tracing a new link needs live subnet calls, which aren't switched on here yet. Try an example, or drop an image to check it against theirs.";

export const OFFLINE_PICTURE_REASON =
  "This picture doesn't match the examples' images. Searching X, Reddit and the web for it needs live subnet calls, which aren't switched on here yet.";

export const NEEDS_LIVE_REASON = "This example needs live subnet calls, which aren't switched on here yet.";

const UNCONFIRMED_REASON = "This example hasn't been confirmed in a live run yet.";

/** The X post behind the Eiffel example. Pasting it offline runs that example. */
const EIFFEL_POST = "https://x.com/example_viral/status/1991000000000000001";
const EIFFEL_STATUS = "1991000000000000001";

const DEMO_FRESH = {
  file: "lighthouse.jpg",
  caption: "Evening at the point lighthouse, taken today",
};

const coreKind = { x_post: "x_url", reddit_post: "reddit_url", image_url: "image_url" } as const;

function linkInput(linkKind: LinkKind, url: string): CoreInput {
  return { kind: coreKind[linkKind], url };
}

async function demoInput(scenario: string): Promise<CoreInput> {
  if (scenario === "demo-eiffel") return { kind: "x_url", url: EIFFEL_POST };
  if (scenario === "demo-fresh") {
    const bytes = new Uint8Array(await readFile(path.join(/* turbopackIgnore: true */ fixtureDir(), "demo-images", DEMO_FRESH.file)));
    return { kind: "image_upload", bytes, mime: "image/jpeg", filename: DEMO_FRESH.file, caption: DEMO_FRESH.caption };
  }
  throw new Error(`unknown demo scenario ${scenario}`);
}

/** Images an upload is compared against offline, and the example each one belongs to. */
export const OFFLINE_COMPARISONS: Readonly<Record<string, OfflineExample>> = {
  "eiffel-edit.jpg": "demo-eiffel",
  "eiffel-1902-original.jpg": "demo-eiffel",
  "eiffel-scan.jpg": "demo-eiffel",
  "lighthouse.jpg": "demo-fresh",
};

export type OfflineExample = "demo-eiffel" | "demo-fresh";

/** Which offline example an uploaded picture belongs to, or null. */
export type ExampleFinder = (bytes: Uint8Array, signal?: AbortSignal) => Promise<OfflineExample | null>;

/** Any file of an example counts when its bytes are identical (the re-uploads too); otherwise the matcher decides. */
function exampleForImage(name: string): OfflineExample | null {
  if (Object.hasOwn(OFFLINE_COMPARISONS, name)) return OFFLINE_COMPARISONS[name];
  if (name.startsWith("eiffel-")) return "demo-eiffel";
  return null;
}

const samePicture: SamePicture = async (a, b, signal) => (await poolVerifyMatch()({ bytes: a }, { bytes: b }, signal)).verified;

export const findOfflineExample: ExampleFinder = async (bytes, signal) => {
  const name = await identifyDemoImage(bytes, Object.keys(OFFLINE_COMPARISONS), samePicture, { signal });
  return name ? exampleForImage(name) : null;
};

function xStatusId(url: string): string | null {
  return /\/status\/(\d+)$/.exec(new URL(url).pathname)?.[1] ?? null;
}

function offlineRun(scenario: string, input: () => Promise<CoreInput>, note?: string): TracePlan {
  return { kind: "run", source: "sample", scenario, input, ...(note ? { note } : {}) };
}

/**
 * Without keys a link or picture can still run if it is one of the examples: the Eiffel post by its status id, or a
 * picture the matcher finds the same as an example's image. Image links are never fetched offline.
 */
async function planOffline(request: Exclude<TraceRequest, { kind: "chip" }>, findExample: ExampleFinder, signal?: AbortSignal): Promise<TracePlan> {
  if (request.kind === "link") {
    if (request.linkKind === "x_post" && xStatusId(request.url) === EIFFEL_STATUS) return offlineRun("demo-eiffel", () => demoInput("demo-eiffel"));
    return { kind: "refused", code: "offline", reason: OFFLINE_LINK_REASON };
  }
  const example = await findExample(request.bytes, signal).catch(() => null);
  if (example === "demo-eiffel") {
    return offlineRun("demo-eiffel", () => demoInput("demo-eiffel"), "Your picture matched this example's image, so this is its offline trace.");
  }
  // The fresh-photo answers do not depend on the input, so the reader's own bytes go in, with no caption or date of ours.
  if (example === "demo-fresh") {
    return offlineRun("demo-fresh", async () => ({ kind: "image_upload", bytes: request.bytes, mime: request.mime, filename: request.name }));
  }
  return { kind: "refused", code: "offline", reason: OFFLINE_PICTURE_REASON };
}

export type PlanOptions = {
  lookup?: (id: string) => ServerChip | undefined;
  findExample?: ExampleFinder;
  /** Cancels offline image matching when the client goes away. */
  signal?: AbortSignal;
};

/** Decides what a request means on this deployment: run an example offline, run live, or say plainly that it cannot run. */
export async function planTrace(
  request: TraceRequest,
  env: Record<string, string | undefined> = process.env,
  { lookup = chipById, findExample = findOfflineExample, signal }: PlanOptions = {},
): Promise<TracePlan> {
  const live = hasLiveKeys(env);
  if (request.kind === "chip") {
    const chip = lookup(request.id);
    if (!chip) return { kind: "refused", code: "not_found", reason: "That example doesn't exist." };
    if (chip.source === "sample") return offlineRun(chip.scenario, () => demoInput(chip.scenario));
    if (!chipRunnable(chip, live)) {
      return live ? { kind: "refused", code: "unconfirmed", reason: UNCONFIRMED_REASON } : { kind: "refused", code: "offline", reason: NEEDS_LIVE_REASON };
    }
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
  if (!live) return planOffline(request, findExample, signal);
  if (request.kind === "link") return { kind: "run", source: "live", input: async () => linkInput(request.linkKind, request.url) };
  return {
    kind: "run",
    source: "live",
    input: async () => ({ kind: "image_upload", bytes: request.bytes, mime: request.mime, filename: request.name }),
  };
}
