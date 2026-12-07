import "server-only";

import { z } from "zod";

import type { PublicChip } from "@/lib/chips";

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
    linkKind: z.enum(["post", "image"]),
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
      }),
    )
    .min(1),
});

const IMAGE_PATH = /\.(?:jpe?g|png|webp|gif)$/i;

/** `image` for a direct image URL (Wikimedia upload host or an image file extension), else `post`. */
export function linkKindOf(link: string): "post" | "image" {
  const url = new URL(link);
  return url.hostname === "upload.wikimedia.org" || IMAGE_PATH.test(url.pathname) ? "image" : "post";
}

/** The sample scenarios in `chips.json` plus the real-post examples from `golden/chips.json`. */
export function buildChips(sample: unknown, goldenFile: unknown): ServerChip[] {
  const samples = z.array(chipSchema.options[0]).parse(sample);
  const live = goldenSchema.parse(goldenFile).chips.map(
    (chip): ServerChip => ({
      source: "live",
      id: chip.id,
      label: chip.label,
      note: chip.display_label,
      link: chip.link,
      linkKind: linkKindOf(chip.link),
    }),
  );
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

/** The list the browser gets: no links. Sample chips always run; live chips run only when subnet keys are set. */
export function publicChips(liveKeys: boolean): PublicChip[] {
  return chips.map((chip) => ({
    id: chip.id,
    label: chip.label,
    note: chip.note,
    source: chip.source,
    runnable: chip.source === "sample" || liveKeys,
  }));
}
