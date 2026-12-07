import "server-only";

import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Where the repo's `core/` and `matcher/` folders are at run time. `next start` runs in `web/`; a Vercel
 * function runs in the root directory's folder inside a tree traced from the repo root. Either way the
 * sibling folder is one level up, and the file tracing in `next.config.ts` puts it there.
 */
export function packageDir(name: "core" | "matcher"): string {
  const roots = [process.env.HEADWATER_ROOT, path.resolve(/* turbopackIgnore: true */ process.cwd(), ".."), process.cwd()];
  for (const root of roots) {
    if (root && existsSync(path.join(/* turbopackIgnore: true */ root, name, "package.json"))) {
      return path.join(/* turbopackIgnore: true */ root, name);
    }
  }
  throw new Error(`could not find the ${name}/ folder next to this app (looked from ${process.cwd()})`);
}

export const fixtureDir = (): string => path.join(/* turbopackIgnore: true */ packageDir("core"), "fixtures");
