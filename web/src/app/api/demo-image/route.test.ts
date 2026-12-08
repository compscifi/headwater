import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { demoImageDir, findDemoImage } from "@/server/demo-images";

import { GET } from "./route";

const get = (query: string) => GET(new Request(`http://localhost/api/demo-image${query}`));
const media = (url: string) => `?media=${encodeURIComponent(url)}`;

describe("GET /api/demo-image", () => {
  it("serves an indexed sample image by its media_url, as a cacheable JPEG", async () => {
    const response = await get(media("https://pbs.twimg.com/media/FIXTURE-eiffel-1902-original.jpg"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toContain("max-age=86400");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.byteLength).toBe(readFileSync(path.join(demoImageDir(), "eiffel-1902-original.jpg")).byteLength);
    expect([...body.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("serves the uploaded sample image by its sha256", async () => {
    const sha = createHash("sha256").update(readFileSync(path.join(demoImageDir(), "lighthouse.jpg"))).digest("hex");
    const response = await get(`?sha256=${sha}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
  });

  it("is a 404 for anything not in the index", async () => {
    for (const query of [
      "",
      media("https://pbs.twimg.com/media/not-a-fixture.jpg"),
      media("eiffel-scan.jpg"),
      `?sha256=${"0".repeat(64)}`,
      "?sha256=not-hex",
    ]) {
      const response = await get(query);
      expect(response.status, query).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("refuses path traversal and file names, which are never read as paths", async () => {
    for (const query of [
      media("../index.json"),
      media("../../package.json"),
      media("/etc/passwd"),
      "?file=../../package.json",
      "?name=lighthouse.jpg",
      media("..%2F..%2Fpackage.json"),
    ]) {
      expect((await get(query)).status, query).toBe(404);
    }
  });
});

describe("findDemoImage", () => {
  it("serves only safe names that the index lists, inside the folder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hw-demo-"));
    await writeFile(path.join(dir, "ok.jpg"), new Uint8Array([0xff, 0xd8, 0xff]));
    await writeFile(
      path.join(dir, "index.json"),
      JSON.stringify({
        images: {
          "https://a/ok.jpg": "ok.jpg",
          "https://a/up.jpg": "../index.json",
          "https://a/abs.jpg": "/etc/hosts",
          "https://a/json": "index.json",
          "https://a/missing.jpg": "missing.jpg",
        },
      }),
    );
    expect(await findDemoImage({ media: "https://a/ok.jpg" }, dir)).toMatchObject({ name: "ok.jpg", type: "image/jpeg" });
    for (const m of ["https://a/up.jpg", "https://a/abs.jpg", "https://a/json", "https://a/missing.jpg"]) {
      expect(await findDemoImage({ media: m }, dir), m).toBeNull();
    }
  });
});
