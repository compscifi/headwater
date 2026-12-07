import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The corpus run decodes ~80 images and matches ~290 pairs in WASM.
    testTimeout: 30_000,
    hookTimeout: 600_000,
    pool: "forks",
  },
});
