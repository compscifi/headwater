// Plays the Eiffel sample and checks every animation frame for two visible items on the line whose boxes overlap
// (an item sliding through another one's words), and for anything above or beside the line that moves while tracing.
// Usage: node scripts/audit-motion.mjs [baseUrl]
import { existsSync } from "node:fs";

import puppeteer from "puppeteer-core";

const base = process.argv[2] ?? "http://localhost:3000";
const chrome =
  process.env.CHROME_PATH ??
  ["/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p)) ??
  "/usr/bin/google-chrome";

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
let failed = false;
try {
  for (const viewport of [
    { name: "390x844", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    { name: "1440x900", width: 1440, height: 900 },
  ]) {
    const page = await browser.newPage();
    await page.setViewport(viewport);
    await page.goto(base, { waitUntil: "networkidle0" });
    await page.evaluate(() => {
      window.__audit = { frames: 0, overlaps: [], shifts: [] };
      const sample = () => {
        const a = window.__audit;
        const river = document.querySelector("#receipt ol");
        const phase = document.querySelector("#receipt")?.getAttribute("data-phase");
        if (river && phase === "running") {
          a.frames += 1;
          const items = [...river.children]
            .filter((li) => Number(getComputedStyle(li).opacity) > 0.05)
            .map((li) => ({ key: li.dataset.key, r: li.getBoundingClientRect() }));
          for (let i = 0; i < items.length; i++)
            for (let j = i + 1; j < items.length; j++) {
              const p = items[i].r, q = items[j].r;
              const overlap = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
              if (overlap > 1) a.overlaps.push(`${items[i].key} / ${items[j].key}: ${overlap.toFixed(0)} px`);
            }
          // The river's own top, relative to the page: it must not move while the trace runs.
          const top = river.getBoundingClientRect().top + scrollY;
          if (a.top !== undefined && Math.abs(top - a.top) > 0.5) a.shifts.push(`river top ${a.top.toFixed(0)} -> ${top.toFixed(0)}`);
          a.top = top;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    for (const button of await page.$$("button")) {
      if (((await button.evaluate((el) => el.textContent)) ?? "").startsWith("Lightning on the Eiffel Tower")) {
        await button.click();
        break;
      }
    }
    await page.waitForFunction(() => document.querySelector("#receipt")?.getAttribute("data-phase") === "done", { timeout: 60000 });
    const a = await page.evaluate(() => window.__audit);
    const overlaps = [...new Set(a.overlaps)];
    const shifts = [...new Set(a.shifts)];
    console.log(`${viewport.name}: ${a.frames} frames while tracing, ${overlaps.length} overlapping pairs, ${shifts.length} river shifts`);
    for (const line of [...overlaps, ...shifts].slice(0, 12)) console.log(`  ${line}`);
    if (overlaps.length || shifts.length) failed = true;
    await page.close();
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
