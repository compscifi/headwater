import { z } from "zod";

import raw from "./chips.json";

const chipSchema = z.discriminatedUnion("placeholder", [
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    link: z.null(),
    placeholder: z.literal(true),
  }),
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    link: z.url(),
    placeholder: z.literal(false),
    /** Fact-check or source page that documents the case's known origin. */
    source: z.url(),
  }),
]);

export type Chip = z.infer<typeof chipSchema>;

/** Parsed at import, so a malformed chips.json fails the build instead of the page. */
export const chips: Chip[] = z.array(chipSchema).parse(raw);
