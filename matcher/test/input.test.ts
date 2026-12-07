import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ImageInputError, loadBytes, prepareImage, verifyMatch } from "../src/index.ts";
import { ORIGINALS_DIR } from "../scripts/corpus.ts";

let server: Server;
let base: string;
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
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const local = { allowPrivateHosts: true };

describe("URL inputs", () => {
  it("fetches and verifies a URL against the same bytes", async () => {
    const evidence = await verifyMatch(`${base}/photo.jpg`, photo, local);
    expect(evidence.verified).toBe(true);
    expect(evidence.phash_distance).toBe(0);
  });

  it("follows redirects", async () => {
    expect((await loadBytes(`${base}/redirect`, local)).equals(photo)).toBe(true);
  });

  it("rejects a declared size over the cap before reading", async () => {
    await expect(loadBytes(`${base}/declared-huge`, local)).rejects.toThrow(/cap/);
  });

  it("aborts an undeclared body once it passes the cap", async () => {
    await expect(loadBytes(`${base}/chunked-huge`, { ...local, maxBytes: 500_000 })).rejects.toThrow(/cap/);
  });

  it("times out a stalled download", async () => {
    await expect(loadBytes(`${base}/slow`, { ...local, timeoutMs: 300 })).rejects.toThrow(/abort|timeout/i);
  });

  it("refuses loopback and private hosts by default", async () => {
    await expect(loadBytes(`${base}/photo.jpg`)).rejects.toThrow(ImageInputError);
    await expect(loadBytes("http://localhost/x.jpg")).rejects.toThrow(/private host/);
    await expect(loadBytes("http://192.168.1.10/x.jpg")).rejects.toThrow(/private host/);
    await expect(loadBytes("http://[::1]/x.jpg")).rejects.toThrow(/private host/);
  });

  it("refuses non-HTTP protocols", async () => {
    await expect(loadBytes("file:///etc/passwd")).rejects.toThrow(/protocol/);
  });

  it("reports bytes that are not an image as an input error", async () => {
    const html = await loadBytes(`${base}/html`, local);
    await expect(prepareImage(html)).rejects.toThrow(ImageInputError);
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
