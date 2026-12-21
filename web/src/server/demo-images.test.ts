import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { demoImageDir, identifyDemoImage, type SamePicture } from "./demo-images";

const file = (name: string) => new Uint8Array(readFileSync(`${demoImageDir()}/${name}`));
const CANDIDATES = ["eiffel-edit.jpg", "eiffel-1902-original.jpg", "eiffel-scan.jpg", "lighthouse.jpg"];

describe("identifyDemoImage", () => {
  it("names an identical file without running the matcher, even one outside the comparison list", async () => {
    const samePicture = vi.fn<SamePicture>(async () => true);
    expect(await identifyDemoImage(file("eiffel-scan-a.jpg"), CANDIDATES, samePicture)).toBe("eiffel-scan-a.jpg");
    expect(await identifyDemoImage(file("lighthouse.jpg"), CANDIDATES, samePicture)).toBe("lighthouse.jpg");
    expect(samePicture).not.toHaveBeenCalled();
  });

  it("asks the matcher about every candidate at once, takes the first confirmed one and cancels the rest", async () => {
    const lighthouse = file("lighthouse.jpg");
    const signals: AbortSignal[] = [];
    const samePicture = vi.fn<SamePicture>(async (_a, b, signal) => {
      signals.push(signal);
      if (b.byteLength === lighthouse.byteLength) return true;
      return new Promise<boolean>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    expect(await identifyDemoImage(new Uint8Array([1, 2, 3]), CANDIDATES, samePicture)).toBe("lighthouse.jpg");
    expect(samePicture).toHaveBeenCalledTimes(4);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it("returns null when nothing matches, counting a matcher error as no match", async () => {
    let n = 0;
    const samePicture: SamePicture = async () => {
      n += 1;
      if (n % 2) throw new Error("worker died");
      return false;
    };
    expect(await identifyDemoImage(new Uint8Array([1, 2, 3]), CANDIDATES, samePicture)).toBeNull();
    expect(n).toBe(4);
  });

  it("reads only plain file names in the folder, and compares nothing when the list is empty", async () => {
    const samePicture = vi.fn<SamePicture>(async () => true);
    expect(await identifyDemoImage(new Uint8Array([1]), ["../../package.json", "missing.jpg"], samePicture)).toBeNull();
    expect(await identifyDemoImage(new Uint8Array([1]), [], samePicture)).toBeNull();
    expect(samePicture).not.toHaveBeenCalled();
  });
});
