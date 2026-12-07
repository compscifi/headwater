import "server-only";

import { z } from "zod";

import type { PublicChip } from "@/lib/chips";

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

/** Parsed at import, so a malformed chips.json fails the build instead of the page. */
const chips: ServerChip[] = z.array(chipSchema).parse(raw);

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
