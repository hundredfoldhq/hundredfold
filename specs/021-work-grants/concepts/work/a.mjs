// Concept A, Hosts first: Work is its own page. One panel per host: the CPU line, the grants as bars on the same time
// axis under it, then that host's queue. A grant opens in a panel docked on the right.
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { HOST_ORDER, HOSTS, BUSY, QUIET, hostReading, countSeries, fmt, dur } from "./sample.mjs";
import { runRow, cpuChart, askedChart, countsChart, splitLegend, barsLayer, axisLabels, kindChip, legend, queueRow, grantDetail, totals, rangeTabs, readings, PX } from "./parts.mjs";
import { desktop, phone } from "./shell.mjs";

const f1 = v => (Math.round(v * 10) / 10).toString();
// what a host's CPU is split into, in words (the budget numbers of the spec)
export function splitText(h) {
  if (h.kind === "cooperative") return `Runs on another machine · asked to run up to ${h.askedLimit} grants at once, not enforced`;
  const grants = h.places === 1 ? `${h.setAside} for grants (one at a time)` : `${h.setAside} for grants (${h.perGrant} each, ${h.places} at once)`;
  const cont = h.containers.mode === "limited" ? `${h.containers.cpus} for containers` : "containers not limited";
  return `${h.cpus} CPUs: ${grants}, ${h.sessions} for agent sessions, ${cont}`;
}

function hostPanel(k, scene, hostId, { W, openId = "", qCol = true, range = "1h", phone = false }) {
  const h = HOSTS[hostId], r = hostReading(hostId, scene);
  const uid = "a" + hostId;
  const enf = h.kind === "enforced";
  const chart = enf ? cpuChart(k, hostId, scene, range, { W, uid, H: phone ? 52 : 78 }) : askedChart(k, hostId, scene, range, { W, uid, H: phone ? 40 : 44 });
  const ax = chart.ax;
  const cnt = countsChart(k, countSeries(scene, hostId, range), ax, { W, H: phone ? 32 : 38, max: enf ? h.places : h.askedLimit, places: enf ? h.places : h.askedLimit, label: h.name });
  const grants = scene.grants.filter(g => g.host === hostId);
  const bars = barsLayer(k, grants, scene, ax, { openId, rowH: phone ? 22 : 16, gap: phone ? 3 : 2, minLabel: phone ? 50 : 56, inert: phone });
  const waiting = r.waiting, run = r.run;
  const asleepGap = r.asleep ? `<span class="w-plot__lbl" style="${phone ? "right:10px" : `left:${PX(ax.x(scene.now - 22))}px`};top:8px">${k.ic("moon", 12)}${phone ? `Asleep since ${r.since}` : `Asleep since ${r.since}. No reading, not zero.`}</span>` : "";
  const plotLbl = !enf ? `<span class="w-plot__lbl w-plot__lbl--l" style="top:6px">${k.ic("eye", 12)}${phone ? "Not measured. Dashed: grants running." : "CPU is not measured here. The dashed shape is the number of grants running, against the 2 it is asked to keep to."}</span>` : "";
  const cntLbl = `<span class="w-rowlbl" style="top:${chart.h + 4}px">Grants: running and waiting</span>`;
  const q = qCol ? `<aside class="w-host__q" aria-label="Running and waiting on ${esc(h.name)}"><h3 class="w-host__qh">Running <span class="h-count">${run.length}</span></h3>${run.length ? `<ol class="w-qlist">${run.map(g => runRow(k, g, scene, { open: g.id === openId })).join("")}</ol>` : `<p class="w-none">${r.asleep ? "Asleep: nothing running." : "Nothing running."}</p>`}<h3 class="w-host__qh">Waiting <span class="h-count">${waiting.length}</span></h3>${waiting.length ? `<p class="w-host__why">${k.ic("clock", 12)}${esc(waiting[0].why)}</p><ol class="w-qlist">${waiting.map((g, i) => queueRow(k, g, scene, { n: i + 1, open: g.id === openId, why: false })).join("")}</ol>` : `<p class="w-none">${k.ic("check", 14)}Nothing waiting.</p>`}</aside>` : "";
  return `<section class="w-host ${phone ? "w-host--m" : ""}" aria-label="${esc(h.name)}">
<header class="w-host__h"><div class="w-host__id"><h2 class="w-host__n h-mono">${esc(h.name)}</h2>${kindChip(k, h)}<span class="w-host__sub">${esc(splitText(h))}</span></div><div class="w-reads">${readings(k, hostId, scene)}</div></header>
<div class="w-host__body ${qCol ? "" : "w-host__body--solo"}"><div class="w-host__chart"><div class="w-plot" style="width:${W}px">${chart.svg}${asleepGap}${plotLbl}</div><div class="w-plot w-cnt" style="width:${W}px">${cnt}${cntLbl.replace(/top:[^"]*/, "top:2px")}</div>${bars.n ? bars.html : `<p class="w-none w-none--bars">No grants in this time.</p>`}<div>${axisLabels(ax)}</div></div>${q}</div></section>`;
}

const legendBlock = k => `<div class="w-legendrow">${legend(k)}</div><div class="w-legendrow w-legendrow--2">${splitLegend(k)}<span class="w-legendrow__x">${k.ic("moon", 12)}A gap means no reading: asleep, or idle so long that measuring stopped. Never zero.</span></div>`;

export function desktopA(ctx, scene, { open = null } = {}) {
  const k = kit(ctx), t = totals(scene);
  const openG = open ? scene.grants.find(g => g.id === open) : null;
  const W = openG ? 520 : 840;
  const enfs = HOST_ORDER.filter(id => HOSTS[id].kind === "enforced");
  const sUse = enfs.reduce((a, id) => a + (scene.sessionsUse[id] || 0), 0), sLim = enfs.filter(id => scene.sessionsUse[id] != null).reduce((a, id) => a + HOSTS[id].sessions, 0);
  const sumItems = `<span class="w-sum__i">${k.ic("progress", 16)}<b>${t.running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${t.queued}</b> waiting</span><span class="w-sum__i">${k.ic("bot", 16)}Agent sessions use <b class="h-num">${f1(sUse)}</b> of ${sLim} CPUs</span>`;
  const head = `<header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">Work</h1><span class="w-sum" role="group" aria-label="Summary">${sumItems}</span></div><div class="h-pagehead__a"><span class="w-when h-num">${scene.day}, ${fmt(scene.now)}</span>${rangeTabs(k, "1h")}${k.btn("Refresh", { v: "ghost", only: true, icon: k.ic("refresh", 18), cls: "h-refresh" })}</div></header>`;
  const panels = HOST_ORDER.map(id => hostPanel(k, scene, id, { W, openId: open || "", qCol: true })).join("");
  const dock = openG ? `<aside class="w-dock" aria-label="Grant details">${grantDetail(k, openG, scene)}</aside>` : "";
  const body = `<div class="h-page w-page w-pa ${openG ? "w-pa--dock" : ""}">${head}${legendBlock(k)}<div class="w-a__cols"><div class="w-scroll">${panels}</div>${dock}</div></div>`;
  return desktop(ctx, { body, title: "Work", label: "Work" });
}

export function phoneA(ctx, scene, { open = null } = {}) {
  const k = kit(ctx), t = totals(scene);
  const openG = open ? scene.grants.find(g => g.id === open) : null;
  const W = 336;
  if (openG) {
    const main = `<div class="w-m__sheet"><div class="w-m__back">${k.btn("Work", { v: "ghost", icon: k.ic("back", 18), cls: "w-m__bk" })}</div>${grantDetail(k, openG, scene, { close: false })}</div>`;
    return phone(ctx, k, { title: "Grant", main });
  }
  const sum = `<div class="w-sum w-sum--m"><span class="w-sum__i">${k.ic("progress", 16)}<b>${t.running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${t.queued}</b> waiting</span></div>`;
  const head = `<div class="h-mhead__row">${rangeTabs(k, "1h")}</div>`;
  const panels = HOST_ORDER.map(id => hostPanel(k, scene, id, { W, qCol: false, phone: true }) + (() => { const w = scene.grants.filter(g => g.host === id && g.state === "queued"), rn = scene.grants.filter(g => g.host === id && g.state === "running"); return `<section class="w-mq" aria-label="Grants on ${esc(HOSTS[id].name)}"><h3 class="w-host__qh">${rn.length} running, ${w.length} waiting on ${esc(HOSTS[id].name)}</h3>${rn.length + w.length ? `<ol class="w-qlist">${rn.map(g => runRow(k, g, scene)).join("")}${w.map((g, i) => queueRow(k, g, scene, { n: i + 1, why: i === 0 })).join("")}</ol>` : `<p class="w-none">${k.ic("check", 14)}Nothing running or waiting.</p>`}</section>`; })()).join("");
  return phone(ctx, k, { title: "Work", head, main: `${sum}<div class="w-m__list">${panels}</div><div class="w-m__legend">${legend(k)}${splitLegend(k)}</div>` });
}

export const cssA = String.raw`
.w-a__cols{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--s4);flex:1;min-height:0}
.w-pa--dock .w-a__cols{grid-template-columns:minmax(0,1fr) 380px}
.w-dock{overflow:auto;min-height:0;padding-bottom:var(--s5)}
.w-host{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) var(--s4) var(--s2);border-radius:var(--r-lg);background:var(--surface-secondary)}
.w-host__h{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);flex-wrap:wrap}
.w-host__id{display:flex;align-items:center;gap:var(--s3);min-width:0;flex-wrap:wrap}
.w-host__n{font-size:var(--fs-lg);line-height:1.5rem;font-weight:600}
.w-host__sub{font-size:var(--fs-sm);color:var(--ink-2)}
.w-reads{display:flex;align-items:center;flex-wrap:wrap}
.w-host__body{display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--s5);align-items:start}
.w-host__body--solo{grid-template-columns:minmax(0,1fr)}
.w-host__chart{min-width:0}
.w-host__q{min-width:0;display:flex;flex-direction:column;gap:var(--s2)}
.w-host__qh{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-sm);font-weight:600}
.w-none--bars{margin-top:var(--s2)}
.w-host--m{padding:var(--s3)}
.w-host--m .w-host__h{flex-direction:column;align-items:stretch;gap:var(--s2)}
.w-host--m .w-reads{display:flex;flex-direction:column;gap:var(--s1)}
.w-host--m .w-read{width:100%;gap:var(--s3);flex-direction:row;justify-content:space-between;align-items:center;padding:0;border-left:0}
.w-m__list{display:flex;flex-direction:column;gap:var(--s3)}
.w-mq{display:flex;flex-direction:column;gap:var(--s2);padding:0 var(--s1) var(--s2)}
`;
