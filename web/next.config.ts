import path from "node:path";

import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
];

/**
 * The matcher is loaded at run time by Node, not bundled (its worker pool starts a Worker from its own
 * file), so the tracer cannot see it. These globs ship it, its production dependencies (sharp with its
 * native binary, OpenCV.js) and core's fixtures and demo images with the trace function.
 */
const traceFiles = [
  "../core/package.json",
  "../core/fixtures/**",
  "../matcher/package.json",
  "../matcher/src/**",
  "../matcher/node_modules/sharp/**",
  "../matcher/node_modules/@img/**",
  "../matcher/node_modules/@emnapi/**",
  "../matcher/node_modules/@techstark/**",
  "../matcher/node_modules/detect-libc/**",
  "../matcher/node_modules/semver/**",
  "../matcher/node_modules/tslib/**",
];

const nextConfig: NextConfig = {
  // Trace from the repo root so server code imported from ../core and ../matcher is bundled.
  outputFileTracingRoot: path.join(__dirname, ".."),
  outputFileTracingIncludes: {
    "/api/trace": traceFiles,
    "/api/demo-image": ["../core/package.json", "../core/fixtures/demo-images/**"],
    // The social card reads its plate and font at request time.
    "/opengraph-image": ["./src/app/og/**"],
    "/twitter-image": ["./src/app/og/**"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
