import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ImageInputError, isPublicAddress, loadBytes, prepareImage, verifyMatch } from "../src/index.ts";
import type { Resolver } from "../src/fetch.ts";
import { TEST_HOOKS } from "../src/internal.ts";
import { ORIGINALS_DIR } from "../scripts/corpus.ts";

let server: Server;
let base: string;
let port: number;
let closedPort: number;
let photo: Buffer;

beforeAll(async () => {
  photo = await readFile(`${ORIGINALS_DIR}flood-street.jpg`);
  server = createServer((req, res) => {
    switch (req.url) {
      case "/photo.jpg":
        res.writeHead(200, { "content-type": "image/jpeg", "content-length": photo.length });
        res.end(photo);
        return;
      case "/redirect":
        res.writeHead(302, { location: "/photo.jpg" });
        res.end();
        return;
      case "/redirect-evil":
        res.writeHead(302, { location: `http://evil.test:${port}/photo.jpg` });
        res.end();
        return;
      case "/redirect-mapped":
        res.writeHead(302, { location: `http://[::ffff:127.0.0.1]:${port}/photo.jpg` });
        res.end();
        return;
      case "/declared-huge":
        res.writeHead(200, { "content-type": "image/jpeg", "content-length": 50_000_000 });
        res.end();
        return;
      case "/chunked-huge": {
        res.writeHead(200, { "content-type": "image/jpeg" });
        const chunk = Buffer.alloc(64 * 1024, 1);
        let sent = 0;
        const pump = () => {
          while (sent < 2_000_000 && res.write(chunk)) sent += chunk.length;
          if (sent < 2_000_000) res.once("drain", pump);
          else res.end();
        };
        pump();
        return;
      }
      case "/slow":
        res.writeHead(200, { "content-type": "image/jpeg" });
        res.write(photo.subarray(0, 100));
        return; // never ends
      case "/html":
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>not an image</html>");
        return;
      default:
        res.writeHead(404);
        res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  closedPort = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

/** The test server is on loopback, so that one exact address is exempted. */
const local = { [TEST_HOOKS]: { allowAddresses: ["127.0.0.1"] } };
const withHooks = (hooks: { resolve?: Resolver; allowAddresses?: string[] }, extra: { timeoutMs?: number } = {}) => ({ ...extra, [TEST_HOOKS]: hooks });

/** A resolver that answers from a table and records every lookup; it never touches the network. */
function stubResolver(table: Record<string, string[]>) {
  const calls: string[] = [];
  const resolve: Resolver = async (host) => {
    calls.push(host);
    const answer = table[host];
    if (!answer) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return answer.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }) as const);
  };
  return { resolve, calls };
}

const noDns: Resolver = async (host) => {
  throw new Error(`resolver must not be called for ${host}`);
};

describe("URL inputs", () => {
  it("fetches and verifies a URL against the same bytes", async () => {
    const evidence = await verifyMatch(`${base}/photo.jpg`, photo, local);
    expect(evidence.verified).toBe(true);
    expect(evidence.phash_distance).toBe(0);
  });

  it("follows redirects", async () => {
    expect((await loadBytes(`${base}/redirect`, local)).equals(photo)).toBe(true);
  });

  it("connects to the address it checked, resolving each host once", async () => {
    const { resolve, calls } = stubResolver({ "images.test": ["127.0.0.1"] });
    const bytes = await loadBytes(`http://images.test:${port}/photo.jpg`, withHooks({ allowAddresses: ["127.0.0.1"], resolve }));
    expect(bytes.equals(photo)).toBe(true);
    expect(calls).toEqual(["images.test"]);
  });

  it("rejects a declared size over the cap before reading", async () => {
    await expect(loadBytes(`${base}/declared-huge`, local)).rejects.toThrow(/cap/);
  });

  it("aborts an undeclared body once it passes the cap", async () => {
    await expect(loadBytes(`${base}/chunked-huge`, { ...local, maxBytes: 500_000 })).rejects.toThrow(/cap/);
  });

  it("refuses non-HTTP protocols", async () => {
    await expect(loadBytes("file:///etc/passwd")).rejects.toThrow(/protocol/);
  });

  it("reports bytes that are not an image as an input error", async () => {
    const html = await loadBytes(`${base}/html`, local);
    await expect(prepareImage(html)).rejects.toThrow(ImageInputError);
  });
});

describe("private and reserved hosts", () => {
  it("refuses loopback without the test exemption", async () => {
    await expect(loadBytes(`${base}/photo.jpg`)).rejects.toThrow(/private or reserved address 127\.0\.0\.1/);
  });

  it.each([
    "http://[::1]/x.jpg",
    "http://[::ffff:127.0.0.1]/x.jpg",
    "http://[::ffff:169.254.169.254]/x.jpg",
    "http://[::]/x.jpg",
    "http://[64:ff9b::7f00:1]/x.jpg",
    "http://[fe80::1]/x.jpg",
    "http://[fd00::1]/x.jpg",
    "http://[ff02::1]/x.jpg",
    "http://[2002:7f00:1::]/x.jpg",
    "http://[2001::1]/x.jpg",
    "http://0.0.0.0/x.jpg",
    "http://10.1.2.3/x.jpg",
    "http://100.64.0.1/x.jpg",
    "http://127.1/x.jpg",
    "http://0x7f000001/x.jpg",
    "http://2130706433/x.jpg",
    "http://169.254.169.254/latest/meta-data/",
    "http://172.31.255.255/x.jpg",
    "http://192.168.1.10/x.jpg",
    "http://198.18.0.1/x.jpg",
    "http://224.0.0.1/x.jpg",
    "http://240.0.0.1/x.jpg",
    "http://255.255.255.255/x.jpg",
  ])("refuses the literal address in %s without connecting", async (url) => {
    await expect(loadBytes(url, withHooks({ resolve: noDns }, { timeoutMs: 200 }))).rejects.toThrow(/private or reserved/);
  });

  it.each([
    ["127.0.0.1.nip.io", ["127.0.0.1"]],
    ["localtest.me", ["127.0.0.1", "::1"]],
    ["localhost", ["::1"]],
    ["metadata.google.internal", ["169.254.169.254"]],
    ["mixed.example", ["93.184.215.14", "10.0.0.7"]],
    ["mapped.example", ["::ffff:10.0.0.7"]],
    ["nat64.example", ["64:ff9b::a00:7"]],
  ])("refuses %s when any resolved address is private", async (host, addresses) => {
    const { resolve } = stubResolver({ [host]: addresses });
    await expect(loadBytes(`http://${host}/x.jpg`, withHooks({ resolve }, { timeoutMs: 200 }))).rejects.toThrow(/private or reserved/);
  });

  it("re-checks every redirect hop", async () => {
    const { resolve, calls } = stubResolver({ "images.test": ["127.0.0.1"], "evil.test": ["10.0.0.7"] });
    await expect(loadBytes(`http://images.test:${port}/redirect-evil`, withHooks({ allowAddresses: ["127.0.0.1"], resolve }))).rejects.toThrow(/evil\.test.*10\.0\.0\.7/);
    expect(calls).toEqual(["images.test", "evil.test"]);
    await expect(loadBytes(`${base}/redirect-mapped`, local)).rejects.toThrow(/::ffff:7f00:1/);
  });

  it("accepts public unicast and nothing else", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.215.14", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
    for (const ip of ["127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::808:808", "2001:db8::1", "3fff::1", "not-an-ip", ""]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });
});

describe("fetch failures are input errors", () => {
  it("wraps a stalled download", async () => {
    const err = await loadBytes(`${base}/slow`, { ...local, timeoutMs: 300 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageInputError);
    expect((err as Error).message).toMatch(/timed out after 300 ms/);
  });

  it("wraps a refused connection", async () => {
    const err = await loadBytes(`http://127.0.0.1:${closedPort}/x.jpg`, local).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageInputError);
    expect((err as Error).message).toMatch(/ECONNREFUSED/);
    expect((err as Error).cause).toBeDefined();
  });

  it("wraps a DNS failure", async () => {
    const { resolve } = stubResolver({});
    await expect(loadBytes("http://nowhere.test/x.jpg", withHooks({ resolve }))).rejects.toThrow(ImageInputError);
  });

  it("puts DNS under the same timeout", async () => {
    const never: Resolver = () => new Promise(() => {});
    const start = performance.now();
    const err = await loadBytes("http://hangs.test/x.jpg", withHooks({ resolve: never }, { timeoutMs: 300 })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageInputError);
    expect((err as Error).message).toMatch(/timed out after 300 ms/);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("does not accept the test hooks as plain option fields", async () => {
    const opts = JSON.parse('{"allowAddresses":["127.0.0.1"],"resolve":null}') as object;
    await expect(loadBytes(`${base}/photo.jpg`, opts)).rejects.toThrow(/private or reserved address 127\.0\.0\.1/);
  });

  it("wraps a TLS failure", async () => {
    const err = await loadBytes(`https://127.0.0.1:${port}/photo.jpg`, local).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageInputError);
    expect((err as Error).message).toMatch(/could not fetch/);
  });

  it("wraps HTTP errors and invalid URLs", async () => {
    await expect(loadBytes(`${base}/missing`, local)).rejects.toThrow(/HTTP 404/);
    await expect(loadBytes("not a url")).rejects.toThrow(ImageInputError);
  });
});

describe("decoding", () => {
  it("honours EXIF orientation", async () => {
    const sideways = await sharp(photo).rotate(270).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const [a, b] = await Promise.all([prepareImage(photo), prepareImage(sideways)]);
    expect([b.width, b.height]).toEqual([a.width, a.height]);
    expect(b.phash).toBe(a.phash);
  });

  it("flattens transparency onto white", async () => {
    const clear = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const img = await prepareImage(clear);
    expect(Math.min(...img.working.data)).toBe(255);
  });
});
