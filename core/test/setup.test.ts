import { describe, expect, it } from "vitest";
import { httpFetchImage, isPrivateAddress } from "../src/setup.ts";

const signal = () => new AbortController().signal;

describe("httpFetchImage refuses private hosts", () => {
  const neverFetch = (async () => {
    throw new Error("must not fetch");
  }) as typeof fetch;
  const publicLookup = async () => ["93.184.215.14"];

  it.each([
    "http://localhost/a.jpg",
    "http://localhost./a.jpg",
    "http://LOCALHOST../a.jpg",
    "http://api.localhost/a.jpg",
    "http://printer.local/a.jpg",
    "http://metadata.internal./a.jpg",
    "http://127.1/a.jpg",
    "http://0x7f000001/a.jpg",
    "http://2130706433/a.jpg",
    "http://0.0.0.0/a.jpg",
    "http://0.1.2.3/a.jpg",
    "http://100.64.1.1/a.jpg",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/a.jpg",
    "http://[::ffff:127.0.0.1]/a.jpg",
    "http://[fd00::1]/a.jpg",
    "http://[fe80::1]/a.jpg",
    "http://[64:ff9b::7f00:1]/a.jpg",
  ])("%s", async (url) => {
    await expect(httpFetchImage(url, signal(), { fetchImpl: neverFetch, lookup: publicLookup })).rejects.toThrow(/refusing to fetch a private address/);
  });

  it("refuses a public-looking name that resolves to a private address", async () => {
    const lookup = async () => ["93.184.215.14", "10.0.0.5"];
    await expect(httpFetchImage("https://127.0.0.1.nip.io/a.jpg", signal(), { fetchImpl: neverFetch, lookup })).rejects.toThrow(
      "refusing to fetch a private address (127.0.0.1.nip.io resolves to 10.0.0.5)",
    );
  });

  it("refuses non-HTTP schemes", async () => {
    await expect(httpFetchImage("file:///etc/passwd", signal(), { fetchImpl: neverFetch })).rejects.toThrow(/refusing to fetch file:/);
  });

  it("classifies addresses", () => {
    for (const ip of ["8.8.8.8", "93.184.215.14", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
    for (const ip of ["10.1.1.1", "172.31.0.1", "192.168.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "2001:db8::1", "2002::1", "::"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });
});

describe("httpFetchImage size cap", () => {
  const lookup = async () => ["93.184.215.14"];

  it("stops reading a body with no content-length as soon as it passes the cap", async () => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = (async () => new Response(body, { headers: { "content-type": "image/jpeg" } })) as typeof fetch;
    await expect(httpFetchImage("https://images.example/a.jpg", signal(), { fetchImpl, lookup, maxBytes: 4096 })).rejects.toThrow(
      "image is larger than 4096 bytes",
    );
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("returns the bytes, type and digest of a small image", async () => {
    const fetchImpl = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } })) as typeof fetch;
    const image = await httpFetchImage("https://images.example/a.png", signal(), { fetchImpl, lookup });
    expect(image.mime).toBe("image/png");
    expect([...image.bytes!]).toEqual([1, 2, 3]);
    expect(image.sha256).toBe("039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81");
  });
});
