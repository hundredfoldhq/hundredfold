// Usage: node build.mjs     writes site/<variant>/<screen>.html and site/index.html
// A small builder of its own, like the decision-prompt concepts': the Hero modules, sample data and icons are imported
// from docs/design/hero-theme (nothing there is edited); the vendored HeroUI stylesheet and fonts are copied so site/ is self-contained.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as data from "../../../docs/design/hero-theme/mockups/build/data-v4.mjs";
import { icon } from "../../../docs/design/hero-theme/mockups/build/icons.mjs";
import { VARIANTS, SHARED, css } from "./work/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const heroSite = path.resolve(here, "../../../docs/design/hero-theme/mockups/site");
export const SITE = path.join(here, "site");
export const ALL = [...VARIANTS, SHARED];
export const isPhone = s => s.includes("phone");
export { VARIANTS, SHARED };

const RESET = `*,*::before,*::after{box-sizing:border-box}html,body{height:100%;margin:0}body{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
button,input,select,textarea{font:inherit;color:inherit}a{color:inherit;text-decoration:none}svg.ic{flex:none;display:inline-block;vertical-align:middle}
h1,h2,h3,h4,p,ul,ol,dl,dd{margin:0;padding:0}ul,ol{list-style:none}table{border-collapse:collapse}`;
const BOOT = `(function(){var q=new URLSearchParams(location.search).get("theme");
var t=(q==="dark"||q==="light")?q:(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
document.documentElement.setAttribute("data-theme",t);document.documentElement.style.colorScheme=t;
document.addEventListener("DOMContentLoaded",function(){document.querySelectorAll("a[href$='.html']").forEach(function(a){a.setAttribute("href",a.getAttribute("href").split("?")[0]+"?theme="+t)})});
window.addEventListener("message",function(e){if(e.data&&e.data.theme){document.documentElement.setAttribute("data-theme",e.data.theme);document.documentElement.style.colorScheme=e.data.theme}})})();`;

export function build() {
  for (const d of ["fonts", "vendor"]) fs.cpSync(path.join(heroSite, d), path.join(SITE, d), { recursive: true });
  fs.mkdirSync(SITE, { recursive: true });
  fs.writeFileSync(path.join(SITE, "style.css"), css);
  const ctx = { data, icon, href: () => "#" };
  let n = 0;
  for (const v of ALL) {
    const out = path.join(SITE, v.id);
    fs.mkdirSync(out, { recursive: true });
    for (const s of v.screens) {
      const mobile = isPhone(s);
      const body = v.render(ctx, s);
      fs.writeFileSync(path.join(out, `${s}.html`), `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="${mobile ? "width=device-width,initial-scale=1,viewport-fit=cover" : "width=1440"}"><title>${v.name} · ${s}</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="../fonts/fonts.css"><link rel="stylesheet" href="../vendor/heroui.min.css"><link rel="stylesheet" href="../style.css"><style>${RESET}</style><script>${BOOT}</script></head>
<body class="screen-${s}${mobile ? " is-mobile" : " is-desktop"}">${body}</body></html>`);
      n++;
    }
  }
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const rows = ALL.map(v => `<section><h2>${esc(v.name)}</h2><p>${esc(v.line)}</p><ul>${v.screens.map(s => `<li><a href="${v.id}/${s}.html">${s}</a> <a class="d" href="${v.id}/${s}.html?theme=dark">dark</a></li>`).join("")}</ul></section>`).join("");
  fs.writeFileSync(path.join(SITE, "index.html"), `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Work page concepts</title>
<link rel="stylesheet" href="fonts/fonts.css"><link rel="stylesheet" href="vendor/heroui.min.css"><style>${RESET}
body{font-family:Inter,system-ui,sans-serif;font-size:15px;line-height:1.5;margin:0 auto;max-width:880px;padding:32px 16px;background:var(--background);color:var(--foreground)}
h1{font-size:24px;line-height:32px}h2{font-size:18px;margin:28px 0 4px}p{margin:4px 0}ul{display:flex;flex-wrap:wrap;gap:6px 18px}a{color:var(--accent-soft-foreground, var(--accent));text-decoration:underline}.d{color:var(--muted);font-size:13px}code{font-family:"JetBrains Mono",monospace}</style><script>${BOOT}</script></head>
<body><h1>Work page concepts</h1><p>Three concepts for the Work page, in the Hero design, plus the Settings section they share. Add <code>?theme=dark</code> for dark.</p>${rows}</body></html>`);
  return n;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log("built", build(), "pages");
