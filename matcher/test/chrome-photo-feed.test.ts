import { describe } from "vitest";
import { chromeCases } from "./chrome-cases.ts";

describe("identical photo-feed chrome", () => chromeCases("photo-feed"));
