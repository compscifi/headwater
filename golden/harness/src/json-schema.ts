import { z } from "zod";
import { GoldenSet } from "./schema.js";

export function goldenSetJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(GoldenSet, {
      target: "draft-2020-12",
      // Every URL in the set is an HttpsUrl; JSON Schema's "uri" format alone does not say so.
      override: ({ jsonSchema }) => {
        if (jsonSchema.format === "uri") jsonSchema.pattern = "^https://";
      },
    }),
    title: "Headwater golden set",
    description:
      "Generated from golden/harness/src/schema.ts by `npm run emit-schema`. Rules JSON Schema cannot express (unique ids, quotes of at most 25 words, a quote per positive case) live in the zod schema.",
  };
}
