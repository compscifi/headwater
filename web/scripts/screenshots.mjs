// Captures the home page states and the sample receipts with headless Chrome.
// Usage: start the app (npm run build && npm start), then
//   node scripts/screenshots.mjs [baseUrl] [outDir] [--receipts]
// --receipts skips the home states. The Eiffel trace is also captured mid-way (checking stops on the line), and the
// length of each finished receipt is printed (document.documentElement.scrollHeight, and in screens).
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";

import puppeteer from "puppeteer-core";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const receiptsOnly = process.argv.includes("--receipts");
const base = args[0] ?? "http://localhost:3000";
const outDir = args[1] ?? "docs/screenshots";
const chrome =
  process.env.CHROME_PATH ??
  ["/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p)) ??
  "/usr/bin/google-chrome";

const viewports = [
  { name: "390x844", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: "1440x900", width: 1440, height: 900, deviceScaleFactor: 1 },
];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function homeStates(page, name) {
  await page.screenshot({ path: `${outDir}/home-idle-${name}.png` });
  await page.screenshot({ path: `${outDir}/home-idle-${name}-full.png`, fullPage: true });

  await page.type("input[type=url]", "https://example.org/article");
  await page.click("button[type=submit]");
  await page.waitForSelector("[role=alert]");
  await page.screenshot({ path: `${outDir}/home-invalid-${name}.png` });

  await page.$eval("input[type=url]", (input) => input.select());
  await page.keyboard.press("Backspace");
  await page.type("input[type=url]", "https://x.com/nasa/status/1234567890");
  await page.click("button[type=submit]");
  await page.waitForFunction(() => document.body.innerText.includes("Nothing was traced."));
  await page.screenshot({ path: `${outDir}/home-unavailable-${name}-full.png`, fullPage: true });
}

async function clickChip(page, chip) {
  for (const button of await page.$$("button")) {
    const text = await button.evaluate((el) => el.textContent ?? "");
    if (text.startsWith(chip)) {
      await button.click();
      return;
    }
  }
  throw new Error(`no example button starting "${chip}"`);
}

await mkdir(outDir, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });

try {
  for (const viewport of viewports) {
    const { name, ...size } = viewport;
    const page = await browser.newPage();
    await page.setViewport(size);

    await page.goto(base, { waitUntil: "networkidle0" });
    await page.evaluate(() => document.fonts.ready);
    if (!receiptsOnly) await homeStates(page, name);

    // An example: the full receipt on sample subnet data, with the matcher run for real.
    for (const [chip, file] of [
      ["Lightning on the Eiffel Tower", "receipt-eiffel"],
      ["A fresh photo, nothing upstream", "receipt-fresh"],
    ]) {
      await page.reload({ waitUntil: "networkidle0" });
      await clickChip(page, chip);
      if (file === "receipt-eiffel") {
        // Mid-trace: copies on the line while our own image match checks them.
        // Wait for two checking stops, one of them on screen, that have arrived (faded in, not sliding; their reaches may still be drawing), so the frame shows the state, not a transition.
        const caught = await page
          .waitForFunction(
            () => {
              const settled = [...document.querySelectorAll('#receipt li[data-status="checking"]')].filter(
                (li) => getComputedStyle(li).opacity === "1" && getComputedStyle(li).transform === "none",
              );
              return settled.length >= 2 && settled.some((li) => li.getBoundingClientRect().top < innerHeight - 120);
            },
            { polling: "raf", timeout: 30000 },
          )
          .then(() => true)
          .catch(() => false);
        if (caught) {
          await page.screenshot({ path: `${outDir}/${file}-tracing-${name}.png` });
        } else {
          console.log(`${name}: no checking stop appeared (this server sends no candidate on row_started)`);
        }
      }
      await page.waitForFunction(() => document.body.innerText.includes("not whether it is true"), { timeout: 60000 });
      await page.waitForSelector("button[type=submit]:not(:disabled)", { timeout: 60000 });
      // The page lands on the answer when a trace ends; let that, the line and the spring settle, and the thumbnails load.
      await pause(1500);
      await page.waitForFunction(
        () => [...document.images].every((img) => (img.loading === "lazy" && img.getBoundingClientRect().top > innerHeight ? true : img.complete)),
        { timeout: 10000 },
      );
      // README shots: one viewport, landed on the answer, exactly as a reader sees it.
      await page.screenshot({ path: `${outDir}/${file}-${name}.png` });
      // The full page is internal QA: load every thumbnail first, lazy or not.
      await page.evaluate(() => document.querySelectorAll("img[loading=lazy]").forEach((img) => (img.loading = "eager")));
      await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => undefined))));
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      console.log(`${file} at ${name}: scrollHeight ${height} px, ${(height / size.height).toFixed(2)} screens`);
      await page.screenshot({ path: `${outDir}/${file}-${name}-full.png`, fullPage: true });
    }

    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`screenshots written to ${outDir}`);
