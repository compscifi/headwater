import http2 from "node:http2";

/**
 * Tests must never reach a paid subnet. A shell that exports real keys would switch the routes to live, so the keys are
 * blanked here; a test that wants live mode stubs its own. Data Universe calls use HTTP/2, which a stubbed `fetch` does
 * not catch, so opening an HTTP/2 connection fails too.
 */
for (const name of ["DESEARCH_API_KEY", "MACROCOSMOS_API_KEY", "CHUTES_API_KEY", "ITSAI_API_KEY", "ITSAI_ENABLED"]) delete process.env[name];

Object.assign(http2, {
  connect: () => {
    throw new Error("tests do not open HTTP/2 connections");
  },
});
