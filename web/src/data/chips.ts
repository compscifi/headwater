import "server-only";

import { z } from "zod";

import type { PublicChip } from "@/lib/chips";
import { parseLink, type LinkKind } from "@/lib/trace-input";

import golden from "../../../golden/chips.json";
import raw from "./chips.json";

const chipSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("sample"),
    id: z.string().min(1),
    label: z.string().min(1),
    note: z.string().min(1),
    scenario: z.string().min(1),
  }),
  z.object({
    source: z.literal("live"),
    id: z.string().min(1),
    label: z.string().min(1),
    note: z.string().min(1),
    link: z.url(),
    linkKind: z.enum(["x_post", "reddit_post", "image_url"]),
    /** Not yet confirmed by a live golden run: never runnable, whatever keys are set. */
    provisional: z.boolean(),
    /** When the image was first posted, for a photo we uploaded ourselves; core measures "earlier" from it. */
    postedAt: z.iso.datetime().optional(),
  }),
]);

export type ServerChip = z.infer<typeof chipSchema>;

const goldenSchema = z.object({
  chips: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        display_label: z.string().min(1),
        link: z.url(),
        provisional: z.boolean(),
        posted_at: z.iso.datetime().optional(),
      }),
    )
    .min(1),
});

/** The offline scenarios in `chips.json` plus the real-post examples from `golden/chips.json`. */
export function buildChips(sample: unknown, goldenFile: unknown): ServerChip[] {
  const samples = z.array(chipSchema.options[0]).parse(sample);
  const live = goldenSchema.parse(goldenFile).chips.map((chip): ServerChip => {
    const parsed = parseLink(chip.link);
    if (!parsed.ok || parsed.input.kind === "image_upload") {
      throw new Error(`Golden chip ${chip.id} has a link the trace cannot take: ${parsed.ok ? "an upload" : parsed.error}`);
    }
    const linkKind: LinkKind = parsed.input.kind;
    return {
      source: "live",
      id: chip.id,
      label: chip.label,
      note: chip.display_label,
      link: parsed.input.url,
      linkKind,
      provisional: chip.provisional,
      ...(chip.posted_at ? { postedAt: chip.posted_at } : {}),
    };
  });
  const all = [...samples, ...live];
  const seen = new Set<string>();
  for (const chip of all) {
    if (seen.has(chip.id)) throw new Error(`Duplicate chip id: ${chip.id}`);
    seen.add(chip.id);
  }
  return all;
}

/** Built at import, so a malformed chips.json or golden/chips.json fails the build instead of the page. */
const chips: ServerChip[] = buildChips(raw, golden);

export function chipById(id: string): ServerChip | undefined {
  return chips.find((chip) => chip.id === id);
}

/** True when a live chip may run: keys are set and a live golden run has confirmed it. */
export function chipRunnable(chip: ServerChip, liveKeys: boolean): boolean {
  return chip.source === "sample" || (liveKeys && !chip.provisional);
}

/** Why a chip cannot run: no live keys, or no live run has confirmed it yet. Null when it can run. */
export function chipLock(chip: ServerChip, liveKeys: boolean): PublicChip["locked"] {
  if (chipRunnable(chip, liveKeys)) return null;
  return liveKeys ? "unconfirmed" : "needs_keys";
}

/** The list the browser gets: no links. Offline chips always run; live chips need subnet keys and a confirming live run. */
export function publicChips(liveKeys: boolean): PublicChip[] {
  return chips.map((chip) => ({
    id: chip.id,
    label: chip.label,
    note: chip.note,
    source: chip.source,
    runnable: chipRunnable(chip, liveKeys),
    locked: chipLock(chip, liveKeys),
  }));
}
