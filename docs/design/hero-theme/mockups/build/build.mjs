// Usage: node build/build.mjs [conceptId ...]   (no args = every concept found in concepts/)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as data from "./data-v4.mjs";
import { icon } from "./icons.mjs";
import { screenIds as memoryScreens } from "../concepts/hero-plus/memory.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SCREENS = ["chat", "chat-solo", "viewer", "console", "board", "todo", "calendar", "palette", "org", "utility", "limits", "settings",
  "m-chat", "m-board", "m-todo", "m-calendar", "m-viewer", "m-console",
  // calendar states (spec 013) the first 18 screens do not draw
  "cal-side", "cal-risk", "cal-moved", "cal-google", "cal-series", "cal-dayoff", "board-private", "m-cal-home", "m-cal-sheet", "m-cal-risk",
  // projects (spec 018)
  "proj-picker", "proj-filter", "proj-board", "proj-board-several", "proj-new", "proj-todo", "m-proj-picker", "m-proj-board",
  // memory (spec 017)
  ...memoryScreens];
SCREENS.push("qa-menu", "qa-unavailable", "qa-confirm", "qa-sent", "qa-closed", "qa-result", "qa-failed", "qa-settings", "qa-edit", "qa-project", "qa-agent", "qa-where", "m-qa-sheet", "m-qa-confirm", "m-qa-result", "m-qa-edit");
// A concept may draw its own set of screens (`screenLabels`) at its own sizes (`sizes`); the rest draw the ones above.
export const screensOf = c => c.meta.screenLabels ? Object.keys(c.meta.screenLabels) : SCREENS;
const isMobile = s => s.startsWith("m-");
export const sizeOf = (c, s) => c.meta.sizes?.[s] || (isMobile(s) ? { width: 390, height: 844 } : { width: 1440, height: 900 });

const RESET = `*,*::before,*::after{box-sizing:border-box}html,body{height:100%;margin:0}body{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
button,input,select,textarea{font:inherit;color:inherit}a{color:inherit;text-decoration:none}svg.ic{flex:none;display:inline-block;vertical-align:middle}
h1,h2,h3,h4,p,ul,ol{margin:0;padding:0}ul,ol{list-style:none}table{border-collapse:collapse}`;
const BOOT = `(function(){var q=new URLSearchParams(location.search).get("theme");
var t=(q==="dark"||q==="light")?q:(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
document.documentElement.setAttribute("data-theme",t);document.documentElement.style.colorScheme=t;
document.addEventListener("DOMContentLoaded",function(){document.querySelectorAll("a[href$='.html']").forEach(function(a){a.setAttribute("href",a.getAttribute("href").split("?")[0]+"?theme="+t)})});
window.addEventListener("message",function(e){if(e.data&&e.data.theme){document.documentElement.setAttribute("data-theme",e.data.theme);document.documentElement.style.colorScheme=e.data.theme}})})();`;

export async function loadConcept(id) {
  const mod = await import(pathToFileURL(path.join(root, "concepts", id, "index.mjs")).href + "?t=" + Date.now());
  return mod.default;
}
export function listConcepts() {
  const dir = path.join(root, "concepts");
  return fs.readdirSync(dir).filter(d => fs.existsSync(path.join(dir, d, "index.mjs"))).sort();
}

export async function buildConcept(id) {
  const c = await loadConcept(id);
  const out = path.join(root, "site", id);
  fs.mkdirSync(out, { recursive: true });
  const ctx = { data, icon, href: s => `${s}.html`, id };
  const screens = screensOf(c);
  const missing = screens.filter(s => typeof c.screens[s] !== "function");
  if (missing.length) throw new Error(`${id}: missing screens ${missing.join(", ")}`);
  for (const s of screens) {
    const body = c.screens[s](ctx);
    const html = `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="${isMobile(s) ? "width=device-width,initial-scale=1,viewport-fit=cover" : `width=${sizeOf(c, s).width}`}"><title>${c.meta.name} · ${s}</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="../fonts/fonts.css">${(c.meta.stylesheets || []).map(h => `<link rel="stylesheet" href="${h}">`).join("")}<style>${RESET}\n${c.css}</style><script>${BOOT}</script></head>
<body class="screen-${s}${isMobile(s) ? " is-mobile" : " is-desktop"}">${body}</body></html>`;
    fs.writeFileSync(path.join(out, `${s}.html`), html);
  }
  // concept metadata for the index / overview pages
  fs.writeFileSync(path.join(root, "site", id, "meta.json"), JSON.stringify(c.meta, null, 2));
  return c;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : listConcepts();
  for (const id of ids) { await buildConcept(id); console.log("built", id); }
}
