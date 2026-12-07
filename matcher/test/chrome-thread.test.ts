import { describe } from "vitest";
import { chromeCases } from "./chrome-cases.ts";

describe("identical thread chrome", () => chromeCases("thread"));
