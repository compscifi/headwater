/** Writes golden/schema.json from the zod schema, so the JSON Schema never drifts from the code. */
import { writeFileSync } from "node:fs";
import { SCHEMA_PATH } from "../src/load.js";
import { goldenSetJsonSchema } from "../src/json-schema.js";

writeFileSync(SCHEMA_PATH, `${JSON.stringify(goldenSetJsonSchema(), null, 2)}\n`);
console.log(`wrote ${SCHEMA_PATH}`);
