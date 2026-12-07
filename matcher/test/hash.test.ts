import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { dhashFromGray, hammingDistance, hashToHex, phashFromGray, prepareImage } from "../src/index.ts";
import { ORIGINALS_DIR } from "../scripts/corpus.ts";

const original = (slug: string) => readFile(`${ORIGINALS_DIR}${slug}.jpg`);

describe("hammingDistance", () => {
  it("counts differing bits across all 64", () => {
    expect(hammingDistance(0n, 0n)).toBe(0);
    expect(hammingDistance(0n, 0xffff_ffff_ffff_ffffn)).toBe(64);
    expect(hammingDistance(0b1011n, 0b0001n)).toBe(2);
  });

  it("formats hashes as 16 hex digits", () => {
    expect(hashToHex(0xabn)).toBe("00000000000000ab");
  });
});

describe("dhashFromGray", () => {
  it("is all ones for a left-to-right brightening ramp and zero for a flat image", () => {
    const ramp = Uint8Array.from({ length: 72 }, (_, i) => (i % 9) * 20);
    expect(dhashFromGray(ramp)).toBe(0xffff_ffff_ffff_ffffn);
    expect(dhashFromGray(new Uint8Array(72).fill(128))).toBe(0n);
  });

  it("rejects the wrong pixel count", () => {
    expect(() => dhashFromGray(new Uint8Array(64))).toThrow(/9x8/);
  });
});

describe("phashFromGray", () => {
  it("ignores a uniform brightness shift", () => {
    const pixels = Uint8Array.from({ length: 1024 }, (_, i) => 40 + (((i * 37) % 151) ^ (i >> 5)));
    const brighter = pixels.map((v) => v + 30);
    // Only the DC coefficient moves, and it is not part of the hash.
    expect(phashFromGray(brighter)).toBe(phashFromGray(pixels));
  });

  it("leaves the DC bit at 0", () => {
    const pixels = Uint8Array.from({ length: 1024 }, (_, i) => 200 + ((i * 13) % 50));
    expect(phashFromGray(pixels) >> 63n).toBe(0n);
  });

  it("inverts every AC bit when the image is inverted", () => {
    const pixels = Uint8Array.from({ length: 1024 }, (_, i) => ((i * 37) % 251) ^ (i >> 5));
    const inverted = pixels.map((v) => 255 - v);
    // The 63 AC coefficients flip sign; the DC bit is 0 in both.
    expect(hammingDistance(phashFromGray(pixels), phashFromGray(inverted))).toBeGreaterThanOrEqual(60);
  });
});

describe("hashes on photos", () => {
  it("are identical for identical bytes", async () => {
    const bytes = await original("lighthouse");
    const [a, b] = await Promise.all([prepareImage(bytes), prepareImage(Buffer.from(bytes))]);
    expect(hammingDistance(a.phash, b.phash)).toBe(0);
    expect(hammingDistance(a.dhash, b.dhash)).toBe(0);
  });

  it("stay close after recompression and resizing", async () => {
    const bytes = await original("market-a");
    const copy = await sharp(bytes).resize({ width: 400 }).jpeg({ quality: 30 }).toBuffer();
    const [a, b] = await Promise.all([prepareImage(bytes), prepareImage(copy)]);
    expect(hammingDistance(a.phash, b.phash)).toBeLessThanOrEqual(4);
    expect(hammingDistance(a.dhash, b.dhash)).toBeLessThanOrEqual(4);
  });

  it("are far apart for unrelated photos", async () => {
    const [a, b] = await Promise.all([original("lighthouse").then(prepareImage), original("bike-protest-a").then(prepareImage)]);
    expect(hammingDistance(a.phash, b.phash)).toBeGreaterThanOrEqual(20);
    expect(hammingDistance(a.dhash, b.dhash)).toBeGreaterThanOrEqual(20);
  });
});
