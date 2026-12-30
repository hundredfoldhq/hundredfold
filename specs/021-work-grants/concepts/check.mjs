// Usage: node check.mjs [variant ...] [--theme=light|dark|both] [--screen=<id>] [--no-build]
// Derived from the decision-prompt concepts' checker (specs/012-decision-prompts/concepts/check.mjs): for every variant x
// screen x theme it screenshots, then reports document overflow, page errors, failed requests, WCAG AA contrast failures,
// clipped or spilling text, phone touch targets under 44px, and a source lint for raw colours, .glass-* and blur.
// Writes shots/<variant>-<screen>-<theme>.png (plus a -full.png of the whole page where the first screen hides some of it)
// and shots/report.txt.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build, ALL, isPhone } from "./build.mjs";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const themeArg = (args.find(a => a.startsWith("--theme=")) || "--theme=both").split("=")[1];
const screenArg = (args.find(a => a.startsWith("--screen=")) || "").split("=")[1];
const ids = args.filter(a => !a.startsWith("--"));
const variants = ids.length ? ALL.filter(v => ids.includes(v.id)) : ALL;
const themes = themeArg === "both" ? ["light", "dark"] : [themeArg];
if (!args.includes("--no-build")) build();

const lines = []; let problems = 0;
const log = s => { console.log(s); lines.push(s); };

// ---- source lint: this work's own files must use Hero tokens only
const own = fs.readdirSync(path.join(here, "work")).filter(f => f.endsWith(".mjs") && f !== "hero-css.mjs").map(f => "work/" + f).concat(["build.mjs"]);
let lint = 0;
for (const f of own) {
  const src = fs.readFileSync(path.join(here, f), "utf8");
  for (const [re, what] of [[/#[0-9a-fA-F]{3,8}\b/g, "hex colour"], [/\brgba?\(/g, "rgb()"], [/\bhsla?\(/g, "hsl()"], [/\b(?:oklch|oklab|lab|lch|hwb|color)\(/g, "colour function"], [/color-mix\(/g, "color-mix()"], [/(?:color|background(?:-color)?|border(?:-[a-z]+)?|fill|stroke|outline(?:-color)?)\s*:\s*[^;}`]*\b(?:white|black|red|green|blue|gray|grey|yellow|orange|purple|pink|silver|navy|teal|maroon|olive|lime|aqua|fuchsia)\b/gi, "named colour"], [/\.glass-/g, ".glass-*"], [/backdrop-filter|\bblur\(/g, "blur"]]) {
    for (const m of src.matchAll(re)) { if (f === "build.mjs" && what === "hex colour") continue; lint++; log(`LINT ${f}: ${what} ${m[0]}`); }
  }
}
log(`SOURCE LINT: ${lint} (raw colours, .glass-*, blur in this work's own files)`);
problems += lint;

const srv = await serve(0);
const port = srv.address().port;
const browser = await chromium.launch({ executablePath: process.env.CHROME || path.join(process.env.HOME, ".cache/ms-playwright/chromium-1254/chrome-linux64/chrome"), args: ["--no-sandbox"] });
const flat = path.join(here, "shots"); fs.mkdirSync(flat, { recursive: true });
const tot = { renders: 0, contrast: 0, errors: 0, hscroll: 0, vscroll: 0, clipped: 0, touch: 0 };

for (const v of variants) {
  const screens = screenArg ? v.screens.filter(x => x === screenArg) : v.screens;
  for (const s of screens) for (const t of themes) {
    const mobile = isPhone(s);
    const shotName = v.id === "settings" ? `settings-${s.replace("-desktop", "")}-${t}` : `${v.id}-${s}-${t}`;
    const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
    const page = await ctx.newPage();
    const errs = [];
    page.on("pageerror", e => errs.push("pageerror " + String(e)));
    page.on("console", m => { if (m.type() === "error") errs.push("console " + m.text()); });
    page.on("requestfailed", r => errs.push("reqfail " + r.url()));
    page.on("response", r => { if (r.status() >= 400 && !r.url().endsWith("favicon.ico")) errs.push(`http ${r.status()} ${r.url()}`); });
    await page.goto(`http://127.0.0.1:${port}/${v.id}/${s}.html?theme=${t}`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(flat, `${shotName}.png`) });
    const r = await page.evaluate(mob => {
      const cvx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
      const parse = c => { if (!c) return null; const m = c.match(/^rgba?\(([^)]+)\)$/); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
        cvx.clearRect(0, 0, 1, 1); cvx.fillStyle = "rgba(0,0,0,0)"; cvx.fillStyle = c; cvx.fillRect(0, 0, 1, 1); const d = cvx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
      const over = (top, bot) => { const a = top.a + bot.a * (1 - top.a); return a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : { r: (top.r * top.a + bot.r * bot.a * (1 - top.a)) / a, g: (top.g * top.a + bot.g * bot.a * (1 - top.a)) / a, b: (top.b * top.a + bot.b * bot.a * (1 - top.a)) / a, a }; };
      const lum = ({ r, g, b }) => { const f = x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
      const bgOf = el => { const chain = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); chain.push(cs); if (cs.backgroundImage !== "none" && !cs.backgroundImage.startsWith("url(")) return null; const c = parse(cs.backgroundColor); if (c && c.a === 1) break; } let acc = { r: 255, g: 255, b: 255, a: 1 }; for (let i = chain.length - 1; i >= 0; i--) { const c = parse(chain[i].backgroundColor); if (c && c.a > 0) acc = over(c, acc); } return acc; };
      const visible = el => { const rc = el.getBoundingClientRect(); if (rc.width === 0 || rc.height === 0) return false; if (rc.bottom < 0 || rc.right < 0 || rc.top > innerHeight || rc.left > innerWidth) return false; const cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none"; };
      const contrast = [], gradient = [], clipped = [], touch = [];
      const seen = new Set();
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        if (!n.nodeValue.trim()) continue; const el = n.parentElement; if (!el || seen.has(el) || !visible(el)) continue; seen.add(el);
        if (el.closest("[data-decor]")) continue; // aria-hidden text that is visible (the option number badges) is still checked
        const cs = getComputedStyle(el);
        let fg = parse(cs.color); if (!fg) continue; const bg = bgOf(el);
        if (!bg) { gradient.push(n.nodeValue.trim().slice(0, 30)); continue; }
        let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity); fg = over({ ...fg, a: fg.a * op }, bg);
        const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
        const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight) >= 700; const large = size >= 24 || (size >= 18.66 && bold);
        if (ratio < (large ? 3 : 4.5)) contrast.push({ txt: n.nodeValue.trim().slice(0, 32), ratio: +ratio.toFixed(2), size });
      }
      for (const el of document.body.querySelectorAll("*")) {
        if (!visible(el) || el.closest(".h-sr")) continue;
        const cs = getComputedStyle(el);
        const hidesX = cs.overflowX === "hidden" || cs.overflowX === "clip", hidesY = cs.overflowY === "hidden" || cs.overflowY === "clip";
        if (!hidesX && !hidesY) continue;
        if (!el.textContent.trim()) continue;
        const cutX = hidesX && el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== "ellipsis";
        const cutY = hidesY && el.scrollHeight > el.clientHeight + 1 && !cs.webkitLineClamp?.match?.(/\d/) && cs.getPropertyValue("-webkit-line-clamp") === "none";
        if (cutX || cutY) clipped.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${cutX ? "x" : ""}${cutY ? "y" : ""} "${el.textContent.trim().slice(0, 28)}"`);
      }
      // text that runs out of its card, panel or the viewport: measured on the text itself (Range rects), because a
      // nowrap heading keeps its element box inside the card while its glyphs do not; plus any element whose content is wider than it is
      const spill = [];
      const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = tw.nextNode());) {
        const el = n.parentElement; if (!n.nodeValue.trim() || !el || !visible(el) || el.closest(".h-sr")) continue;
        if (el.closest(".w-bar, .w-q__cmd, .w-gm, .w-mlanes, .w-tl, .w-xaxis, .w-code, .w-blk, svg")) continue;
        const box = el.closest(".w-card, .w-host, .w-lane, .w-q, .w-detail, .w-pop, .w-mc, .w-banner, .w-sheet, .w-sum, .w-legendrow, .h-pagehead");
        if (!box) continue;
        const bx = box.getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(n);
        for (const rc of rg.getClientRects()) {
          if (rc.width === 0) continue;
          if (rc.right > bx.right + 1 || rc.left < bx.left - 1 || rc.right > innerWidth + 1 || rc.left < -1) { spill.push(`text ${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${n.nodeValue.trim().slice(0, 24)}"`); break; }
        }
      }
      for (const el of document.body.querySelectorAll(".w-card *, .w-host *, .w-q *, .w-detail *, .w-pop *, .w-mc *, .w-banner *, .w-sheet *, .w-sum *")) {
        if (!visible(el) || el.closest(".h-sr") || el.tagName === "INPUT" || el.tagName === "svg" || el.closest("svg") || el.closest(".w-bar, .w-q__cmd, .w-gm, .w-tl, .w-blk, .w-code, .w-table")) continue;
        if (![...el.childNodes].some(c => c.nodeType === 3 && c.nodeValue.trim())) continue;
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline") spill.push(`wide ${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${el.scrollWidth}>${el.clientWidth} "${el.textContent.trim().slice(0, 24)}"`);
      }
      if (mob) for (const el of document.body.querySelectorAll("button, a[href], input, [role=tab], [role=button]")) {
        if (!visible(el) || el.closest(".h-sr")) continue;
        const rc = el.getBoundingClientRect();
        if (Math.min(rc.width, rc.height) < 43.5) touch.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${Math.round(rc.width)}x${Math.round(rc.height)} "${(el.getAttribute("aria-label") || el.textContent).trim().slice(0, 22)}"`);
      }
      return { sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, w: innerWidth, h: innerHeight, contrast, gradient, clipped, touch, spill };
    }, mobile);
    const flags = [];
    if (r.sw > r.w) flags.push(`HSCROLL(${r.sw}>${r.w})`);
    if (r.sh > r.h + 1) flags.push(`VSCROLL(${r.sh}>${r.h})`);
    if (errs.length) flags.push(`ERR x${errs.length}`);
    if (r.contrast.length) flags.push(`CONTRAST x${r.contrast.length}`);
    if (r.clipped.length) flags.push(`CLIPPED? x${r.clipped.length}`);
    if (r.spill.length) flags.push(`SPILL x${r.spill.length}`);
    if (r.touch.length) flags.push(`TOUCH<44 x${r.touch.length}`);
    if (r.gradient.length) flags.push(`unchecked-on-gradient x${r.gradient.length}`);
    tot.renders++; tot.contrast += r.contrast.length; tot.errors += errs.length; tot.hscroll += r.sw > r.w; tot.vscroll += r.sh > r.h + 1; tot.clipped += r.clipped.length + r.spill.length; tot.touch += r.touch.length;
    problems += (r.sw > r.w) + (r.sh > r.h + 1) + errs.length + r.contrast.length + r.clipped.length + r.spill.length + r.touch.length;
    log(`${v.id}/${s}-${t}: ${flags.length ? flags.join(" ") : "ok"}`);
    for (const e of errs) log(`    ${e}`);
    for (const c of r.contrast.slice(0, 15)) log(`    contrast ${JSON.stringify(c)}`);
    for (const c of r.clipped.slice(0, 15)) log(`    clipped ${c}`);
    for (const c of r.spill.slice(0, 15)) log(`    spill ${c}`);
    for (const c of r.touch.slice(0, 15)) log(`    touch ${c}`);
    for (const g of r.gradient.slice(0, 5)) log(`    unchecked (gradient bg) "${g}"`);
    // the whole page: grow the viewport to the scroller's content, for the screens whose first fold hides some of it
    const grow = await page.evaluate(() => { const el = document.querySelector(".w-scroll, .w-m__main, .w-setmain__scroll"); return el ? Math.max(0, el.scrollHeight - el.clientHeight) : 0; });
    if (grow > 8 && !/grant/.test(s)) { await page.setViewportSize({ width: mobile ? 390 : 1440, height: (mobile ? 844 : 900) + grow + 8 }); await page.waitForTimeout(150); await page.screenshot({ path: path.join(flat, `${shotName}-full.png`) }); }
    await ctx.close();
  }
}
await browser.close();
srv.close();
// Impeccable anti-pattern detector (static file mode), light and dark copies of every page. Runs when IMPECCABLE_BIN
// names the skill's scripts/impeccable launcher; `overused-font` is expected (Inter is HeroUI's pinned face).
let detectTotal = "not run (set IMPECCABLE_BIN)";
if (process.env.IMPECCABLE_BIN) {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "detect-dp-"));
  const files = [];
  for (const v of variants) for (const sc of (screenArg ? v.screens.filter(x => x === screenArg) : v.screens)) for (const t of themes) {
    const css = fs.readFileSync(path.join(here, "site", "style.css"), "utf8");
    const src = fs.readFileSync(path.join(here, "site", v.id, `${sc}.html`), "utf8").replace('data-theme="light"', `data-theme="${t}"`).replace('<link rel="stylesheet" href="../style.css">', () => `<style>${css}</style>`);
    const f = path.join(tmp, `${v.id}__${sc}-${t}.html`); fs.writeFileSync(f, src); files.push(f);
  }
  // A detector that cannot run must never read as "0 findings": exit 0 means clean, exit 2 with a JSON list means
  // findings, anything else (launcher refusing to recurse, missing engine, crash) is a hard failure of the check itself.
  let found = [];
  let raw = "", status = 0, runErr = "";
  try { raw = execFileSync(process.env.IMPECCABLE_BIN, ["detect", "--json", "--no-advisory", "--no-config", ...files], { encoding: "utf8", maxBuffer: 64 << 20, timeout: 600000, stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { raw = e.stdout || ""; status = e.status ?? 1; runErr = String(e.stderr || e.message).slice(0, 200); }
  try { found = JSON.parse(raw); } catch { found = null; }
  if (found === null || (status !== 0 && status !== 2)) {
    log(`DETECTOR FAILED (exit ${status}): ${runErr || "no JSON on stdout"}. IMPECCABLE_BIN must be a native engine binary, not the skill launcher.`);
    log("HARD PROBLEMS: 1");
    process.exit(2);
  }
  if (!Array.isArray(found)) found = found.findings || found.results || [];
  const byRule = {};
  for (const f of found) { const k2 = f.antipattern || f.rule || f.id || "?"; (byRule[k2] ||= []).push(`${path.basename(f.file || "")}: ${String(f.snippet || f.message || f.detail || "").slice(0, 110)}`); }
  const real = found.filter(f => (f.antipattern || f.rule || f.id) !== "overused-font");
  detectTotal = `${real.length} (excluding overused-font)${found.length ? "; all rules: " + Object.entries(byRule).map(([k2, v2]) => `${k2} x${v2.length}`).join(", ") : ""}`;
  for (const [k2, v2] of Object.entries(byRule)) for (const x of v2.slice(0, 6)) log(`    ${k2}: ${x}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  problems += real.length;
}
log(`IMPECCABLE FINDINGS: ${detectTotal}`);
log(`TOTALS: ${tot.renders} renders, AA contrast failures ${tot.contrast}, page errors/failed requests ${tot.errors}, HSCROLL ${tot.hscroll}, VSCROLL ${tot.vscroll}, clipped or spilling text ${tot.clipped}, phone targets under 44px ${tot.touch}, source lint ${lint}`);
log(`HARD PROBLEMS: ${problems}`);
if (!screenArg && !ids.length) fs.writeFileSync(path.join(here, "shots", "report.txt"), lines.join("\n") + "\n");
process.exitCode = problems ? 1 : 0;
