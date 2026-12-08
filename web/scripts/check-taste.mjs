#!/usr/bin/env node
// Taste check: fails on the patterns design/taste-plan.md section 8 bans, so the anti-slop list is enforced, not hoped for.
// Usage: npm run check:taste (also run by npm run lint and in CI), or node scripts/check-taste.mjs --report to list without failing.
// Extra banned words (for example names we must never show) come from TASTE_EXTRA_BANNED, comma-separated, so the
// list itself never lands in the public repo.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "src");
const report = process.argv.includes("--report");

// Keyframes allowed by the motion plan (section 6); anything else is a new effect to justify first.
const KEYFRAMES_ALLOWED = new Set(["rise", "surface", "draw", "settle", "sweep"]);
// Selectors where opacity below 1 is a picture or a drawing, never text.
const OPACITY_OK = /thumb|img|svg|seg|reach|arc|dot|spring|fresh|enter|\[hidden\]|::before|::after/;

const CSS_RULES = [
  [/gradient\(/, "gradient (section 8: no gradients; draw the line as ink)"],
  [/box-shadow\s*:/, "box-shadow (no elevation tricks on the dark sheet)"],
  [/backdrop-filter\s*:/, "backdrop-filter (no glass)"],
  [/text-transform\s*:\s*uppercase/, "uppercase text (no tracked caps eyebrows)"],
  [/filter\s*:\s*[^;]*drop-shadow|text-shadow\s*:/, "shadow or glow"],
];

// Motion is transform, opacity and stroke-dashoffset only (section 6). Animating these makes the page reflow per frame.
const LAYOUT_PROPS = /\b(top|left|right|bottom|(?:min-|max-)?(?:height|width)|inset|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|clip-path|all)\b/;
const MOTION_DECL = /(?:^|[\s;{])transition(?:-property)?\s*:\s*([^;}]*)/;

const WORDS = [
  [/\bbots?\b/i, 'say "reads as machine-written", never "bot"'],
  [/\bfake\b/i, "no truth verdicts"],
  [/\bdebunked\b/i, "no truth verdicts"],
  [/\bverified true\b/i, "no truth verdicts"],
  ...(process.env.TASTE_EXTRA_BANNED ?? "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => [new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"), "banned name"]),
];
const EMOJI = /\p{Extended_Pictographic}/u;
const ALLOWED_GLYPHS = new Set(["↗", "↑", "·", "…", "“", "”", "‘", "’", "×"]);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const findings = [];
const add = (file, line, msg, text) => findings.push(`${relative(process.cwd(), file)}:${line}  ${msg}\n    ${text.trim().slice(0, 140)}`);

function checkCss(file) {
  const lines = readFileSync(file, "utf8").split("\n");
  let selector = "";
  let reducedMotion = false;
  let keyframes = null;
  let depth = 0;
  lines.forEach((raw, i) => {
    const text = raw.replace(/\/\*.*?\*\//g, "");
    if (/prefers-reduced-motion/.test(text)) reducedMotion = true;
    if (text.includes("{") && !text.trim().startsWith("@")) selector = text.split("{")[0];
    for (const [re, msg] of CSS_RULES) if (re.test(text)) add(file, i + 1, msg, raw);
    const ls = /letter-spacing\s*:\s*(-?[\d.]+)em/.exec(text);
    if (ls && Number(ls[1]) > 0.02) add(file, i + 1, "letter-spacing above 0.02em (no tracked text)", raw);
    const kf = /@keyframes\s+([\w-]+)/.exec(text);
    if (kf && !KEYFRAMES_ALLOWED.has(kf[1])) add(file, i + 1, `@keyframes ${kf[1]} is not in the motion plan's allowlist`, raw);
    const op = /(?:^|[\s;{])opacity\s*:\s*(0?\.\d+|0)\s*[;}]/.exec(text);
    if (op && !reducedMotion && !OPACITY_OK.test(selector) && !/^\s*(from|to|[\d.%,\s]+)\s*$/.test(selector)) add(file, i + 1, "opacity below 1 on a text container (use a colour token at 4.5:1 instead)", raw);
    const motion = MOTION_DECL.exec(text);
    if (motion && LAYOUT_PROPS.test(motion[1].replace(/var\([^)]*\)|cubic-bezier\([^)]*\)/g, ""))) add(file, i + 1, "transition on a layout property (animate transform, opacity or stroke-dashoffset)", raw);
    if (kf) {
      keyframes = kf[1];
      depth = 0;
    }
    if (keyframes) {
      const prop = /^\s*([a-z-]+)\s*:/.exec(text);
      if (prop && depth >= 2 && LAYOUT_PROPS.test(prop[1])) add(file, i + 1, `@keyframes ${keyframes} animates a layout property`, raw);
      depth += (text.match(/{/g) ?? []).length - (text.match(/}/g) ?? []).length;
      if (depth <= 0 && text.includes("}")) keyframes = null;
    }
    if (/^\s*}\s*$/.test(text) && reducedMotion && !/^\s{2,}/.test(raw)) reducedMotion = false;
  });
}

function checkTsx(file) {
  const lines = readFileSync(file, "utf8").split("\n");
  let inBlock = false;
  lines.forEach((raw, i) => {
    let text = raw;
    if (inBlock) {
      if (!text.includes("*/")) return;
      text = text.slice(text.indexOf("*/") + 2);
      inBlock = false;
    }
    text = text.replace(/\/\*.*?\*\//g, "").replace(/(^|[^:])\/\/.*$/, "$1");
    if (text.includes("/*")) {
      inBlock = true;
      text = text.slice(0, text.indexOf("/*"));
    }
    // Only words a person can read: string literals and JSX text.
    const visible = [...text.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`|>([^<>{}]+)</g)].map((m) => m.slice(1).find((x) => x !== undefined)).join(" ");
    for (const [re, msg] of WORDS) if (re.test(visible)) add(file, i + 1, msg, raw);
    if (/\.transition\s*=|transition:\s*["'`]/.test(text) && LAYOUT_PROPS.test(visible.replace(/var\([^)]*\)|cubic-bezier\([^)]*\)/g, ""))) {
      add(file, i + 1, "transition on a layout property set from code", raw);
    }
    for (const ch of visible) if (EMOJI.test(ch) && !ALLOWED_GLYPHS.has(ch)) add(file, i + 1, `emoji or pictograph "${ch}"`, raw);
  });
}

for (const file of walk(root)) {
  if (/\.test\.|\.spec\./.test(file)) continue;
  if (file.endsWith(".css")) checkCss(file);
  else if (/\.(tsx|ts)$/.test(file)) checkTsx(file);
}

if (findings.length === 0) {
  console.log("check-taste: clean");
} else {
  console.log(`check-taste: ${findings.length} finding(s)\n`);
  console.log(findings.join("\n"));
}
process.exit(findings.length && !report ? 1 : 0);
