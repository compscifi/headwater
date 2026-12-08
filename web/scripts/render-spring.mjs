// Renders the spring mark alone, as the receipt draws it, at 64 px and 16 px (and large, to inspect), to one PNG.
// Usage: node scripts/render-spring.mjs [out.png] [seed,seed,...]
import { existsSync } from "node:fs";

import puppeteer from "puppeteer-core";

import { SPRING_R, SPRING_X, springGeometry } from "../src/lib/spring.ts";

const out = process.argv[2] ?? "docs/screenshots/spring-mark.png";
const seeds = (process.argv[3] ?? "demo-eiffel,rcpt_mxegj6oi_e2bbe212,rcpt_q2v8k1aa_0f3c9e71").split(",");
const chrome =
  process.env.CHROME_PATH ??
  ["/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p)) ??
  "/usr/bin/google-chrome";

const svg = (seed, size) => {
  const g = springGeometry(seed);
  const contours = g.contours
    .map((d, i) => `<path d="${d}" fill="none" stroke="#bf8f70" stroke-width="${i === g.contours.length - 1 ? 1.5 : 1}" stroke-linejoin="round" stroke-linecap="round"/>`)
    .join("");
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" role="img" aria-label="Spring mark, seed ${seed}">${contours}<path d="${g.stream}" stroke="#6fa6d0" stroke-width="2"/><circle cx="${SPRING_X}" cy="${g.cy}" r="${SPRING_R}" fill="#0d0c0a" stroke="#6fa6d0" stroke-width="2"/></svg>`;
};

const rows = seeds
  .map((s) => `<div class="row">${svg(s, 256)}<div class="cell">${svg(s, 64)}<span>64 px</span></div><div class="cell">${svg(s, 16)}<span>16 px</span></div><code>${s}</code></div>`)
  .join("");
const html = `<!doctype html><body style="margin:0;padding:24px;background:#0d0c0a;color:#8f897c;font:14px system-ui">
<style>.row{display:flex;gap:32px;align-items:center;margin-bottom:24px}.cell{display:grid;justify-items:center;gap:8px}code{color:#b8b1a1}</style>${rows}</body>`;

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 760, height: 320, deviceScaleFactor: 2 });
  await page.setContent(html);
  await page.screenshot({ path: out, fullPage: true });
} finally {
  await browser.close();
}
console.log(`spring mark written to ${out}`);
