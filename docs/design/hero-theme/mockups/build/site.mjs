// Usage: node build/site.mjs   Writes site/index.html and site/concepts.json from site/<id>/meta.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCREENS } from "./build.mjs";
import { screenLabels as memoryLabels } from "../concepts/hero-plus/memory.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = path.join(root, "site");
const ORDER = ["hero-plus", "calendar-boards", "calendar-daylight"];
const ids = fs.readdirSync(site).filter(d => fs.existsSync(path.join(site, d, "meta.json")))
  .sort((a, b) => (ORDER.indexOf(a) + 99 * (ORDER.indexOf(a) < 0)) - (ORDER.indexOf(b) + 99 * (ORDER.indexOf(b) < 0)));
const concepts = ids.map(id => ({ ...JSON.parse(fs.readFileSync(path.join(site, id, "meta.json"), "utf8")), id }));
fs.writeFileSync(path.join(site, "concepts.json"), JSON.stringify(concepts, null, 2));

const SCREEN_LABELS = { chat: "Chat (split)", "chat-solo": "Chat (single)", viewer: "Attachment tab", console: "Consoles", board: "Board", todo: "Todo detail", calendar: "Calendar", palette: "⌘K", org: "Org", utility: "Cron", limits: "Limits", settings: "Settings", "m-chat": "Phone chat", "m-board": "Phone board", "m-todo": "Phone Todo", "m-calendar": "Phone calendar", "m-viewer": "Phone attachment", "m-console": "Phone console",
  "cal-risk": "Calendar: deadline warning", "cal-moved": "Calendar: scheduler moved", "cal-google": "Calendar: Google sync", "cal-series": "Calendar: repeating series", "cal-dayoff": "Calendar: day off and busy", "board-private": "Private board", "cal-side": "Calendar: sidebar", "m-cal-home": "Phone: calendar lists", "m-cal-sheet": "Phone: block actions", "m-cal-risk": "Phone: deadline warning",
  "proj-picker": "Projects: switcher", "proj-filter": "Projects: Project filter", "proj-board": "Projects: one project", "proj-board-several": "Projects: several projects", "proj-new": "Projects: New project", "proj-todo": "Projects: Todo page", "m-proj-picker": "Phone projects: switcher", "m-proj-board": "Phone projects: board" };
Object.assign(SCREEN_LABELS, {"qa-menu": "Quick actions: the menu", "qa-unavailable": "Quick actions: no agent", "qa-confirm": "Quick actions: confirm", "qa-sent": "Quick actions: sent", "qa-closed": "Quick actions: closed for you", "qa-result": "Quick actions: reply", "qa-failed": "Quick actions: not finished", "qa-settings": "Quick actions: settings", "qa-edit": "Quick actions: edit", "qa-project": "Quick actions: a project", "qa-agent": "Quick actions: an agent", "qa-where": "Quick actions: whose actions", "m-qa-sheet": "Phone quick actions", "m-qa-confirm": "Phone confirm", "m-qa-result": "Phone reply", "m-qa-edit": "Phone edit"});

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Theme concepts</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="fonts/fonts.css">
<style>
:root{--bg:#f5f5f6;--panel:#fff;--text:#18181b;--muted:#5b5b63;--line:#e4e4e7;--sel:#18181b;--selt:#fff;--stage:#ebebee;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#111113;--panel:#18181b;--text:#ececf0;--muted:#a1a1aa;--line:#2b2b31;--sel:#ececf0;--selt:#111113;--stage:#0b0b0c;color-scheme:dark}}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{font:14px/1.45 Inter,system-ui,sans-serif;background:var(--bg);color:var(--text);display:flex;flex-direction:column}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--panel)}
header h1{font-size:14px;margin:0 8px 0 0;font-weight:650;white-space:nowrap}
.seg{display:flex;flex-wrap:wrap;gap:2px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:2px}
.seg button{border:0;background:transparent;color:var(--text);font:inherit;font-size:13px;padding:5px 10px;border-radius:6px;cursor:pointer;white-space:nowrap}
.seg button[aria-pressed=true]{background:var(--sel);color:var(--selt)}
.seg button:focus-visible,a:focus-visible{outline:2px solid #2f6fed;outline-offset:2px}
.spacer{flex:1}
a{color:inherit}
main{flex:1;min-height:0;overflow:auto;padding:16px}
.frames{display:grid;gap:16px;align-items:start}
.frame{background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}
.frame .cap{display:flex;justify-content:space-between;gap:8px;padding:6px 10px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line)}
.vp{position:relative;overflow:hidden;background:var(--stage)}
.vp iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;background:#fff}
.phone .vp{border-radius:28px;margin:12px auto;box-shadow:0 0 0 10px var(--text)}
.ov{max-width:1200px;margin:0 auto}
.ov h2{font-size:28px;margin:0}
.ov .tag{color:var(--muted);font-size:16px;margin:4px 0 16px}
.ov .grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-bottom:16px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.card h3{font-size:13px;font-weight:600;color:var(--text);margin:0 0 6px}
.card p{margin:0}
.sw{display:flex;gap:6px;align-items:center;margin-top:6px;font-size:12px;color:var(--muted)}
.sw i{width:26px;height:26px;border-radius:6px;border:1px solid var(--line);display:inline-block}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:0}dt{color:var(--muted)}dd{margin:0}
.thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;align-items:start}
.thumbs a{text-decoration:none}
.empty{color:var(--muted);padding:40px;text-align:center}
.plist{max-width:560px;margin:0 auto;display:grid;gap:16px}
.plist h2{font-size:20px;margin:0 0 2px}.plist .tag{color:var(--muted);margin:0 0 8px}
.plist h3{font-size:13px;color:var(--muted);font-weight:600;margin:12px 0 6px}
.plist ul{list-style:none;margin:0;padding:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.plist li+li{border-top:1px solid var(--line)}
.plist li a{display:flex;align-items:center;justify-content:space-between;min-height:48px;padding:0 16px;text-decoration:none;font-size:16px}
.plist li a span{color:var(--muted);font-size:14px}
@media (max-width:760px){header{padding:10px 12px}header h1{width:100%}#screens,#open{display:none}main{padding:12px}}
</style></head><body>
<header>
  <h1>Hundredfold · theme concepts</h1>
  <div class="seg" id="concepts" role="group" aria-label="Concept"></div>
  <div class="seg" id="screens" role="group" aria-label="Screen"></div>
  <div class="spacer"></div>
  <div class="seg" id="themes" role="group" aria-label="Theme"></div>
  <a id="open" href="#" target="_blank" rel="noopener">Open page ↗</a>
</header>
<main id="main"></main>
<script>
const CONCEPTS = ${JSON.stringify(concepts)};
const SCREENS = ${JSON.stringify(SCREENS)};
const LABELS = Object.assign({}, ...CONCEPTS.map(c => c.screenLabels || {}), ${JSON.stringify({ ...SCREEN_LABELS, ...memoryLabels })});
// A concept draws the shared screens, or a set of its own at its own sizes.
const screensOf = id => { if (id === "compare") { const all = [...new Set(CONCEPTS.flatMap(c => screensOf(c.id)))]; return all.filter(s => CONCEPTS.filter(c => screensOf(c.id).includes(s)).length > 1); } const c = CONCEPTS.find(x => x.id === id); return c && c.screenLabels ? Object.keys(c.screenLabels) : SCREENS; };
const sizeOf = (id, s) => { const c = CONCEPTS.find(x => x.id === id); return (c && c.sizes && c.sizes[s]) || (s.startsWith("m-") ? { width: 390, height: 844 } : { width: 1440, height: 900 }); };
const fixScreen = () => { if (st.s !== "overview" && !screensOf(st.c).includes(st.s)) st.s = st.c === "compare" ? "cal-week" : "overview"; };
const q = new URLSearchParams(location.search);
const pick = (v, ok, d) => ok.includes(v) ? v : d;
const st = { c: pick(q.get("c"), CONCEPTS.map(x => x.id).concat(["compare"]), (CONCEPTS[0] && CONCEPTS[0].id) || "compare"), s: pick(q.get("s"), ["overview"].concat(SCREENS, ...CONCEPTS.map(c => screensOf(c.id))), "overview"), t: pick(q.get("t"), ["light", "dark", "both"], "both") };
fixScreen();
if (st.c === "compare" && st.s === "overview") st.s = "cal-week";
const $ = id => document.getElementById(id);
function seg(el, items, key) {
  el.innerHTML = items.map(([v, l]) => '<button type="button" data-v="' + v + '" aria-pressed="' + (st[key] === v) + '">' + l + '</button>').join("");
  el.onclick = e => { const b = e.target.closest("button"); if (!b) return; st[key] = b.dataset.v; fixScreen(); if (key === "c" && st.c === "compare" && st.s === "overview") st.s = "cal-week"; render(); const f = document.querySelector("#" + el.id + ' [data-v="' + st[key] + '"]'); if (f) f.focus(); };
}
const themesFor = () => st.t === "both" ? ["light", "dark"] : [st.t];
const url = (c, s, t) => c + "/" + s + ".html?theme=" + t;
function frame(c, s, t, label) {
  const m = s.startsWith("m-"), { width: W, height: H } = sizeOf(c, s);
  return '<div class="frame' + (m ? " phone" : "") + '"><div class="cap"><span>' + label + '</span><a href="' + url(c, s, t) + '" target="_blank" rel="noopener">open ↗</a></div>' +
    '<div class="vp" data-w="' + W + '" data-h="' + H + '"><iframe title="' + label + '" src="' + url(c, s, t) + '" width="' + W + '" height="' + H + '" tabindex="-1"></iframe></div></div>';
}
function fit() {
  document.querySelectorAll(".vp").forEach(vp => {
    const W = +vp.dataset.w, H = +vp.dataset.h, f = vp.parentElement;
    const avail = vp.closest(".phone") ? Math.min(f.clientWidth - 40, 390) : f.clientWidth;
    const k = Math.min(1, avail / W);
    vp.style.width = W * k + "px"; vp.style.height = H * k + "px";
    vp.firstElementChild.style.transform = "scale(" + k + ")";
  });
}
function cols(n, mobile) { return mobile ? "repeat(auto-fit,minmax(300px,1fr))" : (n > 1 ? "repeat(auto-fit,minmax(min(560px,100%),1fr))" : "1fr"); }
const narrow = () => matchMedia("(max-width: 760px)").matches;
function phoneList() {
  const t = st.t === "dark" ? "dark" : "light";
  const list = c => { const ph = screensOf(c.id).filter(s => s.startsWith("m-")), dk = screensOf(c.id).filter(s => !s.startsWith("m-"));
    const li = s => '<li><a href="' + url(c.id, s, t) + '">' + LABELS[s] + '<span>open ›</span></a></li>';
    return '<section><h2>' + c.name + '</h2><p class="tag">' + (c.tagline || "") + '</p><h3>Phone screens</h3><ul>' + ph.map(li).join("") + '</ul><h3>Desktop screens (open zoomed out)</h3><ul>' + dk.map(li).join("") + '</ul></section>'; };
  const cs = st.c === "compare" ? CONCEPTS : CONCEPTS.filter(x => x.id === st.c);
  return '<div class="plist">' + cs.map(list).join("") + '</div>';
}
function render() {
  if (narrow()) { history.replaceState(null, "", "?c=" + st.c + "&s=" + st.s + "&t=" + st.t);
    seg($("concepts"), CONCEPTS.map(c => [c.id, c.name]).concat([["compare", "Both"]]), "c");
    seg($("themes"), [["light", "Light"], ["dark", "Dark"]], "t");
    $("main").innerHTML = CONCEPTS.length ? phoneList() : '<p class="empty">No concepts built yet.</p>'; return; }
  history.replaceState(null, "", "?c=" + st.c + "&s=" + st.s + "&t=" + st.t);
  seg($("concepts"), CONCEPTS.map(c => [c.id, c.name]).concat([["compare", "Compare all"]]), "c");
  seg($("screens"), (st.c === "compare" ? [] : [["overview", "Overview"]]).concat(screensOf(st.c).map(s => [s, LABELS[s]])), "s");
  seg($("themes"), [["light", "Light"], ["dark", "Dark"], ["both", "Both"]], "t");
  const main = $("main"), c = CONCEPTS.find(x => x.id === st.c);
  $("open").style.visibility = st.s === "overview" || st.c === "compare" ? "hidden" : "visible";
  if (c && st.s !== "overview") $("open").href = url(c.id, st.s, themesFor()[0]);
  if (!CONCEPTS.length) { main.innerHTML = '<p class="empty">No concepts built yet.</p>'; return; }
  if (st.c === "compare") {
    const drawn = CONCEPTS.filter(x => screensOf(x.id).includes(st.s)), n = drawn.length * themesFor().length;
    main.innerHTML = '<div class="frames" style="grid-template-columns:' + cols(n, st.s.startsWith("m-")) + '">' +
      drawn.flatMap(x => themesFor().map(t => frame(x.id, st.s, t, x.name + " · " + t))).join("") + "</div>";
  } else if (st.s === "overview") {
    const sw = p => p.map(h => '<i style="background:' + h + '" title="' + h + '"></i>').join("");
    const T = c.tradeoffs || {};
    main.innerHTML = '<div class="ov"><h2>' + c.name + '</h2><p class="tag">' + (c.tagline || "") + '</p>' +
      '<div class="grid2"><div class="card"><h3>Rationale</h3><p>' + (c.rationale || "") + '</p></div>' +
      '<div class="card"><h3>System</h3><dl><dt>Navigation</dt><dd>' + (c.nav || "") + '</dd><dt>Type</dt><dd>' + (c.type || "") + '</dd><dt>Shape</dt><dd>' + (c.shape || "") + '</dd><dt>Density</dt><dd>' + (c.density || "") + '</dd></dl>' +
      '<div class="sw">Light ' + sw((c.palette || {}).light || []) + '</div><div class="sw">Dark&nbsp; ' + sw((c.palette || {}).dark || []) + '</div></div></div>' +
      '<div class="grid2"><div class="card"><h3>Accessibility</h3><p>' + (T.accessibility || "") + '</p></div><div class="card"><h3>Density</h3><p>' + (T.density || "") + '</p></div><div class="card"><h3>Implementation cost</h3><p>' + (T.implementation || "") + '</p></div></div>' +
      '<div class="thumbs">' + screensOf(c.id).map(s => frame(c.id, s, themesFor()[0], LABELS[s])).join("") + '</div></div>';
  } else {
    const ts = themesFor();
    main.innerHTML = '<div class="frames" style="grid-template-columns:' + cols(ts.length, st.s.startsWith("m-")) + '">' + ts.map(t => frame(c.id, st.s, t, c.name + " · " + LABELS[st.s] + " · " + t)).join("") + "</div>";
  }
  fit();
}
let wasNarrow = narrow(); addEventListener("resize", () => { if (narrow() !== wasNarrow) { wasNarrow = narrow(); render(); } else fit(); });
render();
</script></body></html>`;
fs.writeFileSync(path.join(site, "index.html"), html);
console.log("index:", concepts.map(c => c.id).join(", ") || "(none)");
