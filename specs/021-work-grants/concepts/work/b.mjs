// Concept B, one Capacity page: it folds Auto-Dispatch in. The model allowance and the machines' CPU are two halves of one
// page, with one timeline of what started when (allowance, the board walk, and every machine's grants on one time axis).
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { HOST_ORDER, HOSTS, STATE, ALLOWANCE, allowanceFor, fmt, dur, hm, cpuParts, countSeries, hostReading, agentName, earlier, walkTicks, allowanceSeries } from "./sample.mjs";
import { cpuChart, countsChart, splitLegend, countsLegend, timeAxis, kindChip, legend, grantDetail, totals, rangeTabs, stateIcon, PX, who, waited, ran, runRow, queueRow, packRows } from "./parts.mjs";
import { desktop, phone } from "./shell.mjs";

const RAILOPT = { capacity: true };
const x0L = 150; // label column in the timeline

// one shared axis for the timeline: 24 h ending now
function axis(scene, W, span = 1440) {
  const narrow = W < 500;
  const t1 = scene.now, t0 = t1 - span, x = t => PX(((t - t0) / span) * W);
  const ticks = []; const step = span <= 360 ? 60 : narrow ? 360 : 180; for (let t = Math.ceil(t0 / step) * step; t < t1 - 20; t += step) ticks.push({ t, label: fmt(t) });
  return { t0, t1, x, ticks, W };
}
const runsOf = s => { const out = []; let cur = []; for (const p of s) { if (p.v == null) { if (cur.length) out.push(cur); cur = []; } else cur.push(p); } if (cur.length) out.push(cur); return out; };
const lineSvg = (rs, x, y, cls, W, H, base) => rs.map(r => `<path class="${cls}-a" d="M${x(r[0].t)},${base} ${r.map(q => `L${x(q.t)},${y(q.v)}`).join(" ")} L${x(r[r.length - 1].t)},${base}Z"/><path class="${cls}" d="${r.map((q, i) => `${i ? "L" : "M"}${x(q.t)},${y(q.v)}`).join(" ")}"/>`).join("");

// ---- the timeline: lanes share one time axis
function timeline(k, scene, { W = 1140, openId = "", inert = false } = {}) {
  const ax = axis(scene, W);
  const all = [...earlier(scene).map(e => ({ ...e, id: "" })), ...scene.grants.filter(g => g.startedAt != null)];
  const lanes = [];
  const vg = ax.ticks.map(t => `<line class="w-vgrid" x1="${ax.x(t.t)}" x2="${ax.x(t.t)}" y1="0" y2="100%"/>`).join("");
  // 1: allowance
  const aH = 56, ay = v => PX(4 + (1 - v / 100) * (aH - 8));
  const al = allowanceSeries(scene), rs = runsOf(al);
  const resets = al.filter(p => p.v == null && p.t < scene.now - 5).map(p => `<line class="w-reset" x1="${ax.x(p.t)}" x2="${ax.x(p.t)}" y1="2" y2="${aH - 2}"/>`).join("");
  lanes.push({ label: "Model allowance", sub: "Used in each 5-hour window", h: aH, svg: `<svg class="w-svg" width="${W}" height="${aH}" role="img" aria-label="Model allowance used over the last 24 hours: ${allowanceFor(scene).used}% of the current window">${vg}<line class="w-grid" x1="0" x2="${W}" y1="${ay(100)}" y2="${ay(100)}"/><line class="w-grid" x1="0" x2="${W}" y1="${ay(0)}" y2="${ay(0)}"/>${resets}${lineSvg(rs, ax.x, ay, "w-aline", W, aH, ay(0))}<line class="w-now" x1="${W - 1}" x2="${W - 1}" y1="0" y2="${aH}"/></svg>` });
  // 2: the board walk, one mark per tick; filled and counted when it started sessions
  const wk = walkTicks(scene), wH = 28;
  const marks = wk.map(w => w.started ? `<span class="w-tick w-tick--on" style="left:${ax.x(w.t) - 7}px" title="${fmt(w.t)}: started ${w.started}"><span class="h-num">${w.started}</span></span>` : `<span class="w-tick" style="left:${ax.x(w.t) - 2}px" title="${fmt(w.t)}: started nothing"></span>`).join("");
  lanes.push({ label: "Board walk", sub: "Number = sessions started", h: wH, html: `<div class="w-ticks" style="width:${W}px;height:${wH}px">${marks}</div>` });
  const cnt = countsChart(k, countSeries(scene, null, "24h", earlier(scene)), timeAxis(scene, "24h", 0, W), { W, H: 40, x0: 0, label: "All machines" });
  lanes.push({ label: "Grants", sub: "Running (solid) and waiting (dashed), all machines", h: 40, svg: cnt });
  // 3..5: machines
  for (const id of HOST_ORDER) {
    const h = HOSTS[id], enf = h.kind === "enforced", r = hostReading(id, scene);
    const gs = all.filter(g => g.host === id && (g.endedAt ?? scene.now) >= ax.t0);
    const cH = enf ? 44 : 20;
    let chart = "";
    if (enf) {
      chart = cpuChart(k, id, scene, "24h", { W: W + 6, H: cH, x0: 0, uid: "b" + id, grid: false, budget: false, labels: false }).svg;
    } else chart = `<svg class="w-svg" width="${W}" height="${cH}" role="img" aria-label="${esc(h.name)}: CPU is not measured"><rect x="0" y="0" width="${W}" height="${cH}" fill="url(#bh-h)" class="w-notmeasured"/><line class="w-now" x1="${W - 1}" x2="${W - 1}" y1="0" y2="${cH}"/></svg>`;
    // grants: a mark from start to end, packed in rows; waiting ones stand at now
    const rowsIn = packRows(gs.map(g => ({ ...g, queuedAt: g.startedAt })), scene.now);
    const rH = 8, gap = 2;
    const marksG = rowsIn.items.map(({ g, row }) => { const w = Math.max(3, ax.x(g.endedAt ?? scene.now) - ax.x(g.startedAt)); return `<${g.id && !inert ? "button type=\"button\"" : "span"} class="w-gm w-gm--${g.state} ${openId && g.id === openId ? "is-open" : ""}" style="left:${PX(ax.x(g.startedAt))}px;width:${PX(w)}px;top:${row * (rH + gap)}px;height:${rH}px" ${g.id ? `aria-label="${esc(g.cmd)}, ${STATE[g.state].label}"` : `aria-hidden="true"`}></${g.id && !inert ? "button" : "span"}>`; }).join("");
    const q = scene.grants.filter(g => g.host === id && g.state === "queued");
    const qm = q.map((g, i) => `<span class="w-gq" style="left:${W - 8 - (q.length - i) * 7}px;top:${(rowsIn.n) * (rH + gap) + 1}px" aria-hidden="true"></span>`).join("");
    const gH = Math.max(1, rowsIn.n) * (rH + gap) + (q.length ? 10 : 0);
    const note = r.asleep ? `Asleep since ${r.since}` : enf ? `${r.cpuNow}% now` : "CPU not measured";
    lanes.push({ label: h.name, kind: h, sub: note, h: cH + gH + 4, html: `${chart}<div class="w-gms" style="width:${W}px;height:${gH}px">${marksG}${qm}</div>` });
  }
  const axisHtml = `<div class="w-xaxis w-xaxis--b" style="margin-left:${x0L}px;width:${W}px" aria-hidden="true">${ax.ticks.map(t => `<span style="left:${PX(ax.x(t.t))}px">${t.label}</span>`).join("")}<span class="w-xaxis__now" style="left:${W}px">now</span></div>`;
  const rowsHtml = lanes.map(l => `<div class="w-tl__row"><div class="w-tl__lbl"><span class="w-tl__n ${l.kind ? "h-mono" : ""}">${esc(l.label)}</span>${l.kind ? kindChip(k, l.kind) : ""}<span class="w-tl__s">${esc(l.sub)}</span></div><div class="w-tl__plot" style="width:${W}px;min-height:${l.h}px">${l.svg || ""}${l.html || ""}</div></div>`).join("");
  return `<svg width="0" height="0" style="display:block;width:0;height:0" aria-hidden="true"><defs><pattern id="bh-h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" class="w-hatch"/></pattern></defs></svg>
<div class="w-tl">${rowsHtml}${axisHtml}</div>`;
}

// ---- the two halves
function allowanceCard(k, scene) {
  const A = allowanceFor(scene), w = scene.walk;
  return `<section class="w-card w-card--allow" aria-label="Model allowance"><header class="w-card__h"><h2 class="h-h3">Model allowance</h2><span class="w-card__s">${A.name}</span></header>
<div class="w-allow"><div class="w-allow__big"><span class="w-allow__n h-num">${A.used}%</span><span class="w-allow__l">of the ${A.window} used · ${A.resets}</span></div>
${k.meter("Allowance used in this window", A.used, { tone: "accent", out: `${A.used}%`, hideLabel: true })}
<p class="w-allow__p">${A.pace} Weekly: ${A.weekly}% used.</p></div>
<div class="w-walk"><span class="w-walk__h">${k.ic("route", 14)}Board walk</span><span class="w-chip2">${k.ic("check", 12)}On</span><span class="w-walk__i h-num">Last ${w.last} · next ${w.next}</span><span class="w-walk__i">Started <b class="h-num">${w.started}</b></span><span class="w-walk__i ${w.needsPerson ? "w-walk__i--hi" : ""}">${k.ic("user", 12)}${w.needsPerson ? `<b class="h-num">${w.needsPerson}</b> needs a person` : "Nothing needs a person"}</span></div></section>`;
}
function machinesCard(k, scene) {
  const f1 = v => (Math.round(v * 10) / 10).toString();
  const enfs = HOST_ORDER.filter(id => HOSTS[id].kind === "enforced" && scene.sessionsUse[id] != null);
  const sUse = enfs.reduce((a, id) => a + scene.sessionsUse[id], 0), sLim = enfs.reduce((a, id) => a + HOSTS[id].sessions, 0);
  const rows = HOST_ORDER.map(id => {
    const h = HOSTS[id], r = hostReading(id, scene), enf = h.kind === "enforced";
    let bar = "", val = "", sub = "";
    const gl = `${r.run.length} running · ${r.waiting.length} waiting`;
    if (enf && !r.asleep) {
      const p = r.parts;
      bar = `<span class="w-mbar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${r.cpuNow}" aria-label="${esc(h.name)} CPU ${r.cpuNow}%: grants ${Math.round(p.g)}%, agent sessions ${Math.round(p.s)}%, containers ${Math.round(p.c)}%, everything else ${Math.round(p.o)}%">${["g", "s", "c", "o"].map(x => `<span class="w-mbar__p w-mbar__p--${x}" style="width:${p[x].toFixed(1)}%"></span>`).join("")}<span class="w-mbar__s" style="left:${(h.setAside / h.cpus * 100).toFixed(0)}%" title="${h.setAside} of ${h.cpus} CPUs for grants"></span></span>`;
      val = `<b class="h-num">${r.cpuNow}%</b> CPU`;
      sub = `Waiting for CPU: <b>${r.level}</b> · Sessions ${f1(r.sNow)} of ${h.sessions} · ${h.containers.mode === "limited" ? `Containers ${f1(r.cNow)} of ${h.containers.cpus}` : `<b>Containers not limited</b>, using ${f1(r.cNow)}`} · ${gl}`;
    } else if (enf) { bar = `<span class="w-mbar w-mbar--no" aria-label="${esc(h.name)} is asleep"></span>`; val = `<b>Asleep</b>`; sub = `Since ${r.since}. No reading, not zero. · ${gl}`; }
    else { bar = `<span class="w-mbar w-mbar--asked" role="meter" aria-valuemin="0" aria-valuemax="${h.askedLimit}" aria-valuenow="${r.run.length}" aria-label="${esc(h.name)}: ${r.run.length} of ${h.askedLimit} grants running, not measured"><span class="w-mbar__f w-mbar__f--asked" style="width:${(r.run.length / h.askedLimit * 100)}%"></span></span>`; val = `<b class="h-num">${r.run.length} of ${h.askedLimit}</b> grants`; sub = `CPU, sessions and containers not measured · ${gl}`; }
    return `<li class="w-mrow"><div class="w-mrow__id"><span class="h-mono w-mrow__n">${esc(h.name)}</span>${kindChip(k, h)}</div>${bar}<span class="w-mrow__v">${val}</span><span class="w-mrow__p">${sub}</span></li>`;
  }).join("");
  return `<section class="w-card w-card--mach" aria-label="Machines"><header class="w-card__h"><h2 class="h-h3">Machines</h2><span class="w-card__s">Now · the bar is split four ways, the tick is the grants' share</span></header><ul class="w-mlist">${rows}</ul><div class="w-mnote2">${splitLegend(k)}</div><p class="w-mnote2">${k.ic("bot", 14)}<span>Agent sessions use <b>${f1(sUse)}</b> of their ${sLim} CPUs, shared by all sessions on each machine.</span></p></section>`;
}

// ---- the list under the timeline, as one table with a row that opens in place
function table(k, scene, { openId = "", tab = "waiting" } = {}) {
  const t = totals(scene);
  const tabs = k.tabs([{ label: `Waiting ${t.queued}`, selected: tab === "waiting" }, { label: `Running ${t.running}`, selected: tab === "running" }, { label: "Finished", selected: false }, { label: `Sessions started ${scene.walk.started}`, selected: false }, { label: "Walk history", selected: false }], { label: "Lists", cls: "w-ltabs" });
  const list = scene.grants.filter(g => g.state === (tab === "running" ? "running" : "queued"));
  const rows = list.map((g, i) => {
    const h = HOSTS[g.host], open = g.id === openId;
    const n = tab === "waiting" ? list.filter(x => x.host === g.host).indexOf(g) + 1 : null;
    return `<tr class="w-tr ${open ? "is-open" : ""}"><td class="w-tr__n h-num">${n ? `<span class="w-q__n">${n}</span>` : stateIcon(k, g.state, 16)}</td><td><button type="button" class="w-q__cmd h-mono" aria-expanded="${open}">${k.ic(open ? "chevdown" : "chevron", 12)}${esc(g.cmd)}</button></td><td>${who(k, g)}</td><td><span class="w-q__host">${esc(h.name)}</span></td><td class="h-num">${g.cpus} CPUs</td><td class="h-num">${tab === "waiting" ? dur(waited(g, scene.now)) : dur(ran(g, scene.now))}</td><td class="w-tr__why">${tab === "waiting" ? esc(g.why) : g.cpuTime != null ? `${dur(g.cpuTime)} CPU time` : "CPU not measured"}</td></tr>${open ? `<tr class="w-tr__d"><td></td><td colspan="6">${grantDetail(k, g, scene, { cls: "w-detail--inline", heading: false, close: false })}</td></tr>` : ""}`;
  }).join("");
  return `<section class="w-card w-card--tbl" aria-label="Grants and sessions">${tabs}<table class="w-table"><thead><tr><th scope="col"><span class="h-sr">Place</span></th><th scope="col">Command</th><th scope="col">Agent · Todo</th><th scope="col">Machine</th><th scope="col">CPUs</th><th scope="col">${tab === "waiting" ? "Waited" : "Running"}</th><th scope="col">${tab === "waiting" ? "Why it waits" : "CPU time"}</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

export function desktopB(ctx, scene, { open = null } = {}) {
  const k = kit(ctx);
  const head = `<header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">Capacity</h1><span class="w-sub2">The model allowance and the machines' CPU: what is spent, what is running, what waits.</span></div><div class="h-pagehead__a"><span class="w-when h-num">${scene.day}, ${fmt(scene.now)}</span>${k.btn("Refresh", { v: "ghost", only: true, icon: k.ic("refresh", 18), cls: "h-refresh" })}</div></header>`;
  const banner = `<div class="w-banner" role="note">${k.ic("route", 14)}<span><b>Auto-Dispatch now lives here.</b> The board walk, its history and the sessions it started are in this page. The old address opens it.</span><a class="w-a" href="#">What moved</a></div>`;
  const tl = `<section class="w-card w-card--tl" aria-label="What started when"><header class="w-card__h"><h2 class="h-h3">What started when</h2><span class="w-card__s">The last 24 hours, one time axis</span><span class="h-grow"></span>${legend(k)}${rangeTabs(k, "24h")}</header>${timeline(k, scene, { openId: open || "" })}</section>`;
  const SCROLL = open ? `<script>addEventListener("load",function(){var r=document.querySelector(".w-card--tbl"),s=document.querySelector(".w-scroll");if(r&&s){s.scrollTop=r.getBoundingClientRect().top-s.getBoundingClientRect().top+s.scrollTop-6}})</script>` : "";
  const body = `${SCROLL}<div class="h-page w-page w-pb">${head}<div class="w-scroll">${banner}<div class="w-halves">${allowanceCard(k, scene)}${machinesCard(k, scene)}</div>${tl}${table(k, scene, { openId: open || "", tab: "waiting" })}</div></div>`;
  return desktop(ctx, { body, title: "Capacity", label: "Capacity", capacity: true, active: "capacity" });
}

// the sheet "what happens to today's Auto-Dispatch page"
export function movedB(ctx) {
  const k = kit(ctx);
  const rows = [
    ["Walk overview (on or off, last and next run, what it started, what needs a person)", "Board walk row on the Model allowance card", "Same facts, one line; the capacity glance moves into the allowance figure"],
    ["Tick history (one row per tick, detail on demand)", "Board walk lane in the timeline, and the Walk history list", "Ticks become marks on a time axis you can read against CPU and allowance"],
    ["Capacity graph (Claude allowance, with the starts on it)", "Model allowance card and lane", "Several accounts keep their switcher on the card"],
    ["Sessions list (every session started, per engine)", "Sessions started list", "Unchanged rows, now beside the machine's grants"],
    ["(new) Machines and their CPU", "Machines card, host lanes in the timeline", "Enforced and asked-not-enforced machines look different on purpose"],
    ["(new) Grants: running, waiting, finished", "Waiting and Running lists, a row opens in place", "Why a grant waits is a column"],
  ];
  const tr = rows.map(r => `<tr><td>${esc(r[0])}</td><td class="w-mv__a">${k.ic("arrowRight", 16)}</td><td><b>${esc(r[1])}</b><span class="w-mv__n">${esc(r[2])}</span></td></tr>`).join("");
  const body = `<div class="h-page w-page"><header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">Capacity</h1><span class="w-sub2">What happens to today's Auto-Dispatch page</span></div></header><div class="w-scroll"><section class="w-card"><table class="w-table w-table--mv"><thead><tr><th scope="col">Auto-Dispatch today</th><th scope="col"><span class="h-sr">becomes</span></th><th scope="col">On the Capacity page</th></tr></thead><tbody>${tr}</tbody></table></section>
<section class="w-card"><h2 class="h-h3">Around the page</h2><ul class="w-mv__l"><li><b>Rail:</b> "Auto-Dispatch" is renamed "Capacity", same place, new icon. The address <code class="h-code">/auto-dispatch</code> redirects, so links and bookmarks keep working.</li><li><b>Settings:</b> the board-walk switch stays where it is. The Work section (shared by all three concepts) sits beside it.</li><li><b>Off by default:</b> with work grants off, the Machines card, host lanes and the two lists are not drawn, and the page is today's Auto-Dispatch under a new name.</li><li><b>Phone:</b> Capacity replaces Auto-Dispatch in the More sheet.</li></ul></section></div></div>`;
  return desktop(ctx, { body, title: "Capacity", label: "Capacity", capacity: true, active: "capacity" });
}

export function phoneB(ctx, scene, { open = null } = {}) {
  const k = kit(ctx);
  const sum = `<div class="w-sum w-sum--m"><span class="w-sum__i">${k.ic("progress", 16)}<b>${totals(scene).running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${totals(scene).queued}</b> waiting</span></div>`;
  const W = 322, mini = timeline(k, scene, { W, openId: open || "", inert: true }).replace(/w-tl__lbl/g, "w-tl__lbl w-tl__lbl--m");
  const tl = `<section class="w-card w-card--tl" aria-label="What started when"><header class="w-card__h"><h2 class="h-h3">What started when</h2><span class="w-card__s">24 hours</span></header>${mini}</section>`;
  const list = scene.grants.filter(g => g.state === "queued");
  const rows = list.map((g, i) => { const n = list.filter(x => x.host === g.host).indexOf(g) + 1; const o = g.id === open; return `<li class="w-qwrap">${queueRow(k, { ...g, ahead: n - 1 }, scene, { host: true, n, open: o, tag: "div" })}${o ? grantDetail(k, g, scene, { cls: "w-detail--inline", heading: false, close: false }) : ""}</li>`; }).join("");
  const lst = `<section class="w-card" aria-label="Waiting"><h2 class="h-h3">Waiting <span class="h-count">${list.length}</span></h2><ol class="w-qlist">${rows}</ol></section>`;
  const banner = `<div class="w-banner w-banner--m" role="note">${k.ic("route", 14)}<span><b>Auto-Dispatch now lives here.</b></span></div>`;
  const SCR = open ? `<script>addEventListener("load",function(){var r=document.querySelector(".w-qwrap .is-open"),s=document.querySelector(".w-m__main");if(r&&s){s.scrollTop=r.getBoundingClientRect().top-s.getBoundingClientRect().top+s.scrollTop-60}})</script>` : "";
  return phone(ctx, k, { title: "Capacity", main: `${SCR}${banner}${allowanceCard(k, scene)}${machinesCard(k, scene)}${tl}${lst}<div class="w-m__legend">${legend(k)}</div>` });
}

export const cssB = String.raw`
.w-sub2{font-size:var(--fs-sm);color:var(--ink-2)}
.w-banner{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--accent-soft);color:var(--accent-soft-foreground);font-size:var(--fs-sm)}
.w-banner .w-a{margin-left:auto;color:inherit;white-space:nowrap}
.w-halves{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:var(--s3)}
.w-card{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary);min-width:0}
.w-card__h{display:flex;align-items:center;gap:var(--s3);flex-wrap:wrap}
.w-card__s{font-size:var(--fs-sm);color:var(--ink-2)}
.w-allow{display:flex;flex-direction:column;gap:var(--s2)}
.w-allow__big{display:flex;align-items:baseline;gap:var(--s3);flex-wrap:wrap}
.w-allow__n{font-size:var(--fs-2xl);line-height:2.25rem;font-weight:600;letter-spacing:-.02em}
.w-allow__l,.w-allow__p{font-size:var(--fs-sm);color:var(--ink-2)}
.w-walk{display:flex;align-items:center;flex-wrap:wrap;gap:var(--s2) var(--s4);padding-top:var(--s2);border-top:1px solid var(--separator);font-size:var(--fs-sm)}
.w-walk__h{display:inline-flex;align-items:center;gap:6px;font-weight:600}
.w-walk__i{display:inline-flex;align-items:center;gap:5px;color:var(--ink-2)}
.w-walk__i b{color:var(--foreground)}
.w-walk__i--hi{color:var(--foreground);font-weight:600}
.w-chip2{display:inline-flex;align-items:center;gap:4px;padding:0 8px;height:22px;border-radius:11px;background:var(--success-soft);color:var(--success-soft-foreground);font-size:var(--fs-xs);font-weight:500}
.w-mlist{display:flex;flex-direction:column;gap:var(--s3)}
.w-mrow{display:grid;grid-template-columns:200px minmax(90px,1fr) 96px;align-items:center;gap:2px var(--s3);font-size:var(--fs-sm)}
.w-mrow__p{grid-column:2 / -1}
.w-mbar{display:flex;overflow:hidden}
.w-mbar__p{display:block;height:100%}
.w-mbar__p--g{background:var(--accent)}
.w-mbar__p--s{background-color:var(--success);background-image:repeating-linear-gradient(-45deg,var(--foreground) 0 1px,transparent 1px 4px)}
.w-mbar__p--c{background-color:var(--warning);background-image:radial-gradient(var(--foreground) 1px,transparent 1.4px);background-size:5px 5px}
.w-mbar__p--o{background:var(--muted)}
.w-mrow__id{display:flex;align-items:center;gap:var(--s2);min-width:0;flex-wrap:wrap}
.w-mrow__n{font-weight:600}
.w-mrow__p,.w-mrow__g{color:var(--ink-2);font-size:var(--fs-xs)}
.w-mrow__p b{color:var(--foreground)}
.w-mbar{position:relative;display:flex;overflow:hidden;height:12px;border-radius:6px;background:var(--default)}
.w-mbar__f{position:absolute;left:0;top:0;bottom:0;border-radius:5px;background:var(--accent)}
.w-mbar__f--asked{background:var(--surface);border:1.5px dashed var(--foreground);border-radius:5px}
.w-mbar__s{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--foreground);border-radius:1px}
.w-mbar--asked{background:var(--default)}
.w-mbar--no{background:repeating-linear-gradient(45deg,var(--default) 0 4px,var(--surface) 4px 8px)}
.w-mnote2{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-sm);color:var(--ink-2);padding-top:var(--s2);border-top:1px solid var(--separator)}
.w-mnote2 b{color:var(--foreground)}
/* the timeline */
.w-tl{display:flex;flex-direction:column;gap:var(--s2);overflow-x:auto}
.w-tl__row{display:grid;grid-template-columns:150px auto;gap:0;align-items:start}
.w-tl__lbl{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding-right:var(--s2);min-width:0}
.w-tl__n{font-size:var(--fs-sm);font-weight:600}
.w-tl__s{font-size:var(--fs-xs);color:var(--ink-2)}
.w-tl__plot{position:relative;overflow:hidden;border-radius:var(--r-sm);background:var(--surface)}
.w-aline{fill:none;stroke:var(--accent);stroke-width:2}
.w-aline-a{fill:var(--accent);fill-opacity:.14}
.w-line2{fill:none;stroke:var(--accent);stroke-width:1.75}
.w-line2-a{fill:var(--accent);fill-opacity:.2}
.w-reset{stroke:var(--foreground);stroke-width:1;stroke-dasharray:2 3;stroke-opacity:.6}
.w-ticks{position:relative}
.w-tick{position:absolute;top:11px;width:4px;height:6px;border-radius:2px;background:var(--muted)}
.w-tick--on{top:3px;display:inline-flex;align-items:center;justify-content:center;width:14px;height:20px;border-radius:7px;background:var(--accent);color:var(--accent-foreground);font-size:11px;font-weight:600}
.w-gms{position:relative}
.w-gm{position:absolute;border-radius:2px;border:1px solid var(--separator);background:var(--default);padding:0;min-width:3px}
.w-gm--running{background:var(--accent);border-color:var(--accent)}
.w-gm--failed{background:var(--danger-soft);border-color:var(--danger)}
.w-gm--timed_out{background:var(--warning-soft);border:1px dashed var(--warning)}
.w-gm--cancelled{background:var(--surface)}
.w-gm.is-open{outline:2px solid var(--focus);outline-offset:1px}
.w-gq{position:absolute;width:5px;height:8px;border:1.5px dashed var(--foreground);border-radius:2px}
.w-xaxis--b{margin-top:2px}
.w-card--tl .w-legend{margin-left:auto}
.w-ltabs{align-self:flex-start;max-width:100%}
.w-ltabs .tabs__tab{white-space:nowrap}
.w-table{width:100%;border-collapse:collapse;font-size:var(--fs-sm)}
.w-table th{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);text-align:left;padding:0 var(--s2) var(--s2)}
.w-table td{padding:6px var(--s2);border-top:1px solid var(--separator);vertical-align:middle}
.w-tr.is-open td{background:var(--surface)}
.w-tr .w-q__cmd{display:inline-flex;align-items:center;gap:6px;flex:none;max-width:260px}
.w-tr__why{color:var(--ink-2);font-size:var(--fs-xs)}
.w-tr__d td{background:var(--surface);padding-top:0}
.w-detail--inline{background:var(--surface);padding:var(--s2) var(--s3)}
.w-tr__d .w-detail--inline{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:var(--s5)}
.w-tr__d .w-detail--inline{grid-template-areas:"s d" "a d" ". d";grid-template-rows:auto auto 1fr}
.w-tr__d .w-steps{grid-area:s}
.w-tr__d .w-dl{grid-area:d}
.w-tr__d .w-d__acts{grid-area:a;align-self:start}
.w-tr__d .w-out,.w-tr__d .w-d__h{grid-column:1}
.w-table--mv td{vertical-align:top;padding:var(--s3) var(--s2)}
.w-mv__a{color:var(--ink-2);width:32px}
.w-mv__n{display:block;font-size:var(--fs-xs);color:var(--ink-2);margin-top:2px}
.w-mv__l{display:flex;flex-direction:column;gap:var(--s2);font-size:var(--fs-sm)}
.w-qwrap{display:flex;flex-direction:column;gap:var(--s1)}
.w-banner--m{font-size:var(--fs-sm)}
.w-m .w-card{padding:var(--s3)}
.w-m .w-mrow{grid-template-columns:minmax(0,1fr) auto;row-gap:var(--s1)}
.w-m .w-mrow .w-mbar{grid-column:1 / -1;grid-row:2}
.w-m .w-mrow__v{justify-self:end}
.w-m .w-tl__row{grid-template-columns:minmax(0,1fr);gap:var(--s1)}
.w-m .w-tl{overflow-x:visible}
.w-m .w-xaxis--b{margin-left:0!important}
`;
