import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Chips, GoldenSet } from "./schema.js";

export const HARNESS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const GOLDEN_DIR = resolve(HARNESS_DIR, "..");
export const GOLDEN_SET_PATH = resolve(GOLDEN_DIR, "golden-set.json");
export const CHIPS_PATH = resolve(GOLDEN_DIR, "chips.json");
export const SCHEMA_PATH = resolve(GOLDEN_DIR, "schema.json");
export const RESULTS_DIR = resolve(GOLDEN_DIR, "results");

function parseFile<T extends z.ZodType>(schema: T, path: string): z.infer<T> {
  const result = schema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!result.success) {
    throw new Error(`${path} is invalid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const loadGoldenSet = (path = GOLDEN_SET_PATH): GoldenSet => parseFile(GoldenSet, path);
export const loadChips = (path = CHIPS_PATH): Chips => parseFile(Chips, path);
