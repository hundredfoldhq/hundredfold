// Usage: node build/contrast.mjs <conceptId> [screen ...] [--theme=light|dark|both]
// Lists text elements whose colour/background contrast is below WCAG AA (4.5, or 3 for large text).
// Backgrounds are composited from ancestors; gradients/images are skipped (reported as "bg?" when no solid colour found).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const themeArg = (args.find(a => a.startsWith("--theme=")) || "--theme=both").split("=")[1];
const rest = args.filter(a => !a.startsWith("--"));
const id = rest[0];
const ALL = ["chat", "board", "todo", "org", "utility", "settings", "m-chat", "m-board"];
const screens = rest.length > 1 ? rest.slice(1) : ALL;
const themes = themeArg === "both" ? ["light", "dark"] : [themeArg];
const browser = await chromium.launch({ executablePath: process.env.CHROME || path.join(process.env.HOME, ".cache/ms-playwright/chromium-1254/chrome-linux64/chrome"), args: ["--no-sandbox"] });
let total = 0;
for (const s of screens) for (const t of themes) {
  const mobile = s.startsWith("m-");
  const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${process.env.PORT || 8828}/${id}/${s}.html?theme=${t}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const bad = await page.evaluate(() => {
    const cvx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const parse = c => { if (!c) return null; const m = c.match(/^rgba?\(([^)]+)\)$/); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
      // oklch()/oklab()/color-mix() etc.: let the canvas convert to sRGB
      cvx.clearRect(0, 0, 1, 1); cvx.fillStyle = "rgba(0,0,0,0)"; cvx.fillStyle = c; cvx.fillRect(0, 0, 1, 1); const d = cvx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
    const over = (top, bot) => { const a = top.a + bot.a * (1 - top.a); return a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : { r: (top.r * top.a + bot.r * bot.a * (1 - top.a)) / a, g: (top.g * top.a + bot.g * bot.a * (1 - top.a)) / a, b: (top.b * top.a + bot.b * bot.a * (1 - top.a)) / a, a }; };
    const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
    const bgOf = el => { const chain = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); chain.push(cs); if (cs.backgroundImage !== "none") return null; const c = parse(cs.backgroundColor); if (c && c.a === 1) break; } let acc = { r: 255, g: 255, b: 255, a: 1 }; for (let i = chain.length - 1; i >= 0; i--) { const c = parse(chain[i].backgroundColor); if (c && c.a > 0) acc = over(c, acc); } return acc; };
    const out = []; const seen = new Set();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      if (!n.nodeValue.trim()) continue; const el = n.parentElement; if (!el || seen.has(el)) continue; seen.add(el);
      const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.opacity === "0") continue;
      let fg = parse(cs.color); const bg = bgOf(el); if (!fg) continue; if (!bg) { out.push({ txt: n.nodeValue.trim().slice(0, 30), ratio: "bg?" }); continue; }
      let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity); fg = over({ ...fg, a: fg.a * op }, bg);
      const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
      const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight) >= 700; const large = size >= 24 || (size >= 18.66 && bold);
      if (ratio < (large ? 3 : 4.5)) out.push({ txt: n.nodeValue.trim().slice(0, 30), ratio: +ratio.toFixed(2), size, cls: el.className && String(el.className).slice(0, 30) });
    }
    return out;
  });
  total += bad.length;
  console.log(`${id}/${s}-${t}: ${bad.length} low-contrast text nodes`);
  for (const b of bad.slice(0, 12)) console.log("   ", JSON.stringify(b));
  await ctx.close();
}
await browser.close();
console.log("TOTAL", total);
