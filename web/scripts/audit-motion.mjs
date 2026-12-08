// Plays the Eiffel sample and checks every animation frame for two visible items on the line whose boxes overlap
// (an item sliding through another one's words), and for anything above or beside the line that moves: the sample
// banner (top and height), the number, the timing lines and the river's top, from the moment each appears, through
// the switch to done, until 1.5 s after it. Only the line's own items may grow.
// Usage: node scripts/audit-motion.mjs [baseUrl] [--reduced]
// --reduced emulates prefers-reduced-motion: then no item may slide (transform), and the 120 ms fade must be seen.
import { existsSync } from "node:fs";

import puppeteer from "puppeteer-core";

const base = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "http://localhost:3000";
const reduced = process.argv.includes("--reduced");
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
    if (reduced) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.goto(base, { waitUntil: "networkidle0" });
    await page.evaluate(() => {
      window.__audit = { frames: 0, overlaps: [], shifts: [], slides: 0, fades: 0 };
      const sample = () => {
        const a = window.__audit;
        const river = document.querySelector("#receipt ol");
        const phase = document.querySelector("#receipt")?.getAttribute("data-phase");
        if (river && phase === "running") {
          a.frames += 1;
          for (const li of river.children) {
            const cs = getComputedStyle(li);
            if (cs.transform !== "none") a.slides += 1;
            if (Number(cs.opacity) > 0.05 && Number(cs.opacity) < 0.95) a.fades += 1;
          }
          const items = [...river.children]
            .filter((li) => Number(getComputedStyle(li).opacity) > 0.05)
            .map((li) => ({ key: li.dataset.key, r: li.getBoundingClientRect() }));
          for (let i = 0; i < items.length; i++)
            for (let j = i + 1; j < items.length; j++) {
              const p = items[i].r, q = items[j].r;
              const overlap = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
              if (overlap > 1) a.overlaps.push(`${items[i].key} / ${items[j].key}: ${overlap.toFixed(0)} px`);
            }
        }
        if (river && (phase === "running" || (phase === "done" && (a.doneAt ??= performance.now()) > performance.now() - 1500))) {
          // Page coordinates, so the one scroll to the receipt on a phone does not count as a move.
          for (const [part, edge] of [["banner", "top"], ["banner", "height"], ["number", "top"], ["timing", "top"], ["river", "top"]]) {
            const el = document.querySelector(`#receipt [data-part="${part}"]`);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const value = edge === "top" ? r.top + scrollY : r.height;
            const key = `${part} ${edge}`;
            a.first ??= {};
            if (a.first[key] === undefined) a.first[key] = value;
            else if (Math.abs(value - a.first[key]) > 1) a.shifts.push(`${key} ${a.first[key].toFixed(0)} -> ${value.toFixed(0)} (${phase})`);
          }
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
    await new Promise((resolve) => setTimeout(resolve, 1700));
    const a = await page.evaluate(() => window.__audit);
    const overlaps = [...new Set(a.overlaps)];
    const shifts = [...new Set(a.shifts)];
    const tracked = Object.keys(a.first ?? {});
    // A sample run has all five; fewer means the selectors no longer match and the audit would pass by seeing nothing.
    if (tracked.length < 5) {
      console.log(`${viewport.name}: tracked only ${tracked.join(", ") || "nothing"}`);
      failed = true;
    }
    console.log(`${viewport.name}: ${a.frames} frames while tracing, ${overlaps.length} overlapping pairs, ${shifts.length} moves above or beside the line (tracked: ${tracked.join(", ")})`);
    for (const line of [...overlaps, ...shifts].slice(0, 12)) console.log(`  ${line}`);
    if (overlaps.length || shifts.length) failed = true;
    if (reduced) {
      console.log(`  reduced motion: ${a.slides} item-frames sliding, ${a.fades} item-frames mid-fade`);
      if (a.slides > 0 || a.fades === 0) failed = true;
    }
    await page.close();
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
