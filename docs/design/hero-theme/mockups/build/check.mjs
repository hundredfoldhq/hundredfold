// Usage: node build/check.mjs <conceptId> [screen ...] [--theme=light|dark|both] [--no-build]
// Builds the concept, then for every screen x theme: screenshot, document overflow, page errors,
// failed requests, WCAG AA contrast failures and clipped text. Writes shots/<id>/report.txt.
// Needs the static server on :8828 serving ./site.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { buildConcept, loadConcept, screensOf, sizeOf } from "./build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const themeArg = (args.find(a => a.startsWith("--theme=")) || "--theme=both").split("=")[1];
const rest = args.filter(a => !a.startsWith("--"));
const id = rest[0];
if (!id) { console.error("usage: node build/check.mjs <conceptId> [screen ...]"); process.exit(2); }
const concept = await loadConcept(id), SCREENS = screensOf(concept);
const screens = rest.length > 1 ? rest.slice(1) : SCREENS;
const themes = themeArg === "both" ? ["light", "dark"] : [themeArg];
const port = process.env.PORT || 8828;
if (!args.includes("--no-build")) await buildConcept(id);

const browser = await chromium.launch({ executablePath: process.env.CHROME || path.join(process.env.HOME, ".cache/ms-playwright/chromium-1254/chrome-linux64/chrome"), args: ["--no-sandbox"] });
const out = path.join(root, "shots", id); fs.mkdirSync(out, { recursive: true });
const lines = []; let problems = 0;
const log = s => { console.log(s); lines.push(s); };

for (const s of screens) for (const t of themes) {
  const mobile = s.startsWith("m-");
  const ctx = await browser.newContext({ viewport: sizeOf(concept, s), deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", e => errs.push("pageerror " + String(e)));
  page.on("console", m => { if (m.type() === "error") errs.push("console " + m.text()); });
  page.on("requestfailed", r => errs.push("reqfail " + r.url()));
  page.on("response", r => { if (r.status() >= 400 && !r.url().endsWith("favicon.ico")) errs.push(`http ${r.status()} ${r.url()}`); });
  await page.goto(`http://127.0.0.1:${port}/${id}/${s}.html?theme=${t}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(out, `${s}-${t}.png`) });
  const r = await page.evaluate(() => {
    const cvx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const parse = c => { if (!c) return null; const m = c.match(/^rgba?\(([^)]+)\)$/); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
      // oklch()/oklab()/color-mix() etc.: let the canvas convert to sRGB
      cvx.clearRect(0, 0, 1, 1); cvx.fillStyle = "rgba(0,0,0,0)"; cvx.fillStyle = c; cvx.fillRect(0, 0, 1, 1); const d = cvx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
    const over = (top, bot) => { const a = top.a + bot.a * (1 - top.a); return a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : { r: (top.r * top.a + bot.r * bot.a * (1 - top.a)) / a, g: (top.g * top.a + bot.g * bot.a * (1 - top.a)) / a, b: (top.b * top.a + bot.b * bot.a * (1 - top.a)) / a, a }; };
    const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
    const bgOf = el => { const chain = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); chain.push(cs); if (cs.backgroundImage !== "none" && !cs.backgroundImage.startsWith("url(")) return null; const c = parse(cs.backgroundColor); if (c && c.a === 1) break; } let acc = { r: 255, g: 255, b: 255, a: 1 }; for (let i = chain.length - 1; i >= 0; i--) { const c = parse(chain[i].backgroundColor); if (c && c.a > 0) acc = over(c, acc); } return acc; };
    const visible = el => { const rc = el.getBoundingClientRect(); if (rc.width === 0 || rc.height === 0) return false; if (rc.bottom < 0 || rc.right < 0 || rc.top > innerHeight || rc.left > innerWidth) return false; const cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none"; };
    const contrast = [], gradient = [], clipped = [];
    const seen = new Set();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      if (!n.nodeValue.trim()) continue; const el = n.parentElement; if (!el || seen.has(el) || !visible(el)) continue; seen.add(el);
      if (el.closest("[aria-hidden=true],[data-decor]")) continue;
      const cs = getComputedStyle(el);
      let fg = parse(cs.color); if (!fg) continue; const bg = bgOf(el);
      let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity);
      if (!bg) { // on a gradient: measured below, from the pixels the text sits on
        const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2;
        const top = document.elementFromPoint(x, y); if (!top || !(el.contains(top) || top.contains(el))) continue; // covered by something else
        gradient.push({ txt: n.nodeValue.trim().slice(0, 32), x: b.x, y: b.y, w: b.width, h: b.height, fg: { ...fg, a: fg.a * op }, size: parseFloat(cs.fontSize), bold: parseInt(cs.fontWeight) >= 700 }); continue; }
      fg = over({ ...fg, a: fg.a * op }, bg);
      const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
      const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight) >= 700; const large = size >= 24 || (size >= 18.66 && bold);
      if (ratio < (large ? 3 : 4.5)) contrast.push({ txt: n.nodeValue.trim().slice(0, 32), ratio: +ratio.toFixed(2), size });
    }
    // clipped text: an element that hides overflow while its content is larger, with no ellipsis and not a scroll pane
    for (const el of document.body.querySelectorAll("*")) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      const hidesX = cs.overflowX === "hidden" || cs.overflowX === "clip", hidesY = cs.overflowY === "hidden" || cs.overflowY === "clip";
      if (!hidesX && !hidesY) continue;
      if (!el.textContent.trim()) continue;
      const cutX = hidesX && el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== "ellipsis";
      const cutY = hidesY && el.scrollHeight > el.clientHeight + 1 && !cs.webkitLineClamp?.match?.(/\d/) && cs.getPropertyValue("-webkit-line-clamp") === "none";
      if (cutX || cutY) clipped.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${cutX ? "x" : ""}${cutY ? "y" : ""} "${el.textContent.trim().slice(0, 28)}"`);
    }
    return { sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, w: innerWidth, h: innerHeight, contrast, gradient, clipped };
  });
  if (r.gradient.length) {
    await page.addStyleTag({ content: "*{color:transparent!important;text-decoration-color:transparent!important}svg{visibility:hidden!important}" });
    const shot = (await page.screenshot({ scale: "css" })).toString("base64");
    r.contrast.push(...await page.evaluate(async ({ shot, items }) => {
      const img = new Image(); img.src = `data:image/png;base64,${shot}`; await img.decode();
      const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d", { willReadFrequently: true }); c.drawImage(img, 0, 0);
      const lum = p => p.reduce((s, v, i) => { v /= 255; return s + [.2126, .7152, .0722][i] * (v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); }, 0);
      return items.flatMap(t => {
        const x = Math.max(0, Math.floor(t.x)), y = Math.max(0, Math.floor(t.y)), w = Math.min(img.width - x, Math.ceil(t.w)), h = Math.min(img.height - y, Math.ceil(t.h)); if (w < 1 || h < 1) return [];
        const d = c.getImageData(x, y, w, h).data; let worst = 21;
        for (let i = 0; i < d.length; i += 4) { const bg = [d[i], d[i + 1], d[i + 2]], fg = [t.fg.r, t.fg.g, t.fg.b].map((v, k) => v * t.fg.a + bg[k] * (1 - t.fg.a)), a = lum(fg), b = lum(bg); worst = Math.min(worst, (Math.max(a, b) + .05) / (Math.min(a, b) + .05)); }
        return worst < (t.size >= 24 || (t.size >= 18.66 && t.bold) ? 3 : 4.5) ? [{ txt: t.txt, ratio: +worst.toFixed(2), size: t.size, on: "gradient" }] : [];
      });
    }, { shot, items: r.gradient }));
  }
  const flags = [];
  if (r.sw > r.w) flags.push(`HSCROLL(${r.sw}>${r.w})`);
  if (r.sh > r.h + 1) flags.push(`VSCROLL(${r.sh}>${r.h})`);
  if (errs.length) flags.push(`ERR x${errs.length}`);
  if (r.contrast.length) flags.push(`CONTRAST x${r.contrast.length}`);
  if (r.clipped.length) flags.push(`CLIPPED? x${r.clipped.length}`);
  if (r.gradient.length) flags.push(`measured-on-gradient x${r.gradient.length}`);
  problems += (r.sw > r.w) + (r.sh > r.h + 1) + errs.length + r.contrast.length;
  log(`${s}-${t}: ${flags.length ? flags.join(" ") : "ok"}`);
  for (const e of errs) log(`    ${e}`);
  for (const c of r.contrast.slice(0, 15)) log(`    contrast ${JSON.stringify(c)}`);
  for (const c of r.clipped.slice(0, 15)) log(`    clipped? ${c}`);
  await ctx.close();
}
await browser.close();

// Impeccable anti-pattern detector (static file mode), light and dark copies. Skipped unless IMPECCABLE_BIN is set.
if (process.env.IMPECCABLE_BIN) {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const bin = process.env.IMPECCABLE_BIN; // optional: path to the Impeccable skill's scripts/impeccable
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `detect-${id}-`));
  const files = [];
  for (const s of SCREENS) for (const t of ["light", "dark"]) {
    const src = fs.readFileSync(path.join(root, "site", id, `${s}.html`), "utf8").replace('data-theme="light"', `data-theme="${t}"`);
    const f = path.join(tmp, `${s}-${t}.html`); fs.writeFileSync(f, src); files.push(f);
  }
  let found = [];
  try {
    const outp = execFileSync(bin, ["detect", "--json", "--no-advisory", "--no-config", ...files], { encoding: "utf8", maxBuffer: 64 << 20, timeout: 300000, stdio: ["ignore", "pipe", "pipe"] });
    found = JSON.parse(outp || "[]");
  } catch (e) {
    try { found = JSON.parse(e.stdout || "[]"); } catch { log(`DETECT ERROR: ${String(e.message).slice(0, 200)}`); }
  }
  if (!Array.isArray(found)) found = found.findings || found.results || [];
  const byRule = {};
  for (const f of found) { const k = f.antipattern || f.rule || f.id || "?"; (byRule[k] ||= []).push(`${path.basename(f.file || "")}: ${String(f.snippet || f.message || f.detail || "").slice(0, 110)}`); }
  log(`IMPECCABLE FINDINGS: ${found.length}${found.length ? "  (" + Object.entries(byRule).map(([k, v]) => `${k} x${v.length}`).join(", ") + ")" : ""}`);
  for (const [k, v] of Object.entries(byRule)) for (const x of v.slice(0, 6)) log(`    ${k}: ${x}`);
  fs.rmSync(tmp, { recursive: true, force: true });
}
log(`HARD PROBLEMS: ${problems}  (overflow + errors + contrast; "clipped?" lines are for you to judge in the PNGs)`);
fs.writeFileSync(path.join(out, "report.txt"), lines.join("\n") + "\n");
process.exitCode = problems ? 1 : 0;
await import("./site.mjs"); // refresh site/index.html so this concept is listed
