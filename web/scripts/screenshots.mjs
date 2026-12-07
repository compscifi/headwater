// Captures the home page states with headless Chrome.
// Usage: start the app (npm run build && npm start), then
//   node scripts/screenshots.mjs [baseUrl] [outDir]
import { mkdir } from "node:fs/promises";

import puppeteer from "puppeteer-core";

const base = process.argv[2] ?? "http://localhost:3000";
const outDir = process.argv[3] ?? "docs/screenshots";
const chrome = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

const viewports = [
  { name: "390x844", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: "1440x900", width: 1440, height: 900, deviceScaleFactor: 1 },
];

await mkdir(outDir, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });

try {
  for (const viewport of viewports) {
    const { name, ...size } = viewport;
    const page = await browser.newPage();
    await page.setViewport(size);

    await page.goto(base, { waitUntil: "networkidle0" });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${outDir}/home-idle-${name}.png` });
    await page.screenshot({ path: `${outDir}/home-idle-${name}-full.png`, fullPage: true });

    await page.type("input[type=url]", "https://example.org/article");
    await page.click("button[type=submit]");
    await page.waitForSelector("[role=alert]");
    await page.screenshot({ path: `${outDir}/home-invalid-${name}.png` });

    await page.focus("input[type=url]");
    await page.keyboard.down("Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
    await page.type("input[type=url]", "https://x.com/nasa/status/1234567890");
    await page.click("button[type=submit]");
    await page.waitForFunction(() => document.body.innerText.includes("Nothing was traced."));
    await page.screenshot({ path: `${outDir}/home-unavailable-${name}-full.png`, fullPage: true });

    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`screenshots written to ${outDir}`);
