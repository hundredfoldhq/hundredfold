// Concept C, Schedule first: the page is one lane chart. Each machine is a lane as tall as its CPU budget; grants are
// blocks stacked by the CPUs they hold; the CPU line is laid over them; a "now" line splits the past (a time axis)
// from what comes next (the queue, in order, with no time promised).
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { HOST_ORDER, HOSTS, STATE, fmt, dur, cpuSeries, hostReading, agentName } from "./sample.mjs";
import { timeAxis, kindChip, legend, grantDetail, totals, rangeTabs, stateChip, PX, who, waited, ran } from "./parts.mjs";
import { desktop, phone } from "./shell.mjs";

const U = 20; // px per CPU in a desktop lane

// first-fit stacking: each grant gets a bottom offset (in CPUs) that is free for its whole time
function stack(grants, now, budget) {
  const placed = [];
  for (const g of [...grants].sort((a, b) => a.startedAt - b.startedAt)) {
    const a = g.startedAt, b = g.endedAt ?? now + 1;
    let off = 0;
    for (; off <= budget - g.cpus; off++) {
      const clash = placed.some(p => p.a < b && a < p.b && p.off < off + g.cpus && off < p.off + p.g.cpus);
      if (!clash) break;
    }
    placed.push({ g, a, b, off });
  }
  return placed;
}

function lane(k, scene, hostId, { Wp, Wn, u = U, x0 = 40, range = "1h", openId = "", phone = false }) {
  const h = HOSTS[hostId], enf = h.kind === "enforced", r = hostReading(hostId, scene);
  const budget = enf ? h.setAside : h.askedLimit, total = enf ? h.cpus : h.askedLimit;
  const ax = timeAxis(scene, range, x0, x0 + Wp);
  const Hh = total * u, yb = c => PX(Hh - c * u); // CPUs -> px from the top
  const grants = scene.grants.filter(g => g.host === hostId && g.startedAt != null && (g.endedAt ?? scene.now) >= ax.t0);
  const placed = stack(grants, scene.now, budget);
  const blocks = placed.map(({ g, off }) => {
    const a = Math.max(g.startedAt, ax.t0), b = g.endedAt ?? scene.now;
    const w = Math.max(6, ax.x(b) - ax.x(a)), hgt = g.cpus * u - 2;
    const two = hgt >= 40 && w > 90, three = hgt >= 58 && w > 90;
    return `<${phone ? "span role=\"img\"" : "button type=\"button\""} class="w-blk w-bar w-bar--${g.state} ${openId === g.id ? "is-open" : ""}" style="left:${PX(ax.x(a) - x0)}px;width:${PX(w - 1)}px;top:${PX(Hh - (off + g.cpus) * u + 1)}px;height:${hgt}px" aria-label="${esc(g.cmd)}, ${STATE[g.state].label}, ${g.cpus} CPUs, ${esc(agentName(g.agent))}, ${g.todo}" title="${esc(g.cmd)} · ${g.cpus} CPUs">
<span class="w-blk__r1">${w >= 24 ? `<span class="w-bar__i">${k.ic(STATE[g.state].icon, 12)}</span>` : ""}${w >= 60 ? `<span class="w-bar__t">${esc(g.cmd)}</span>` : ""}${w >= 150 && !phone ? `<span class="w-bar__c h-num">${g.cpus}</span>` : ""}</span>${two ? `<span class="w-blk__r2">${esc(agentName(g.agent))} · ${g.todo}</span>` : ""}${three ? `<span class="w-blk__r2">${dur(g.endedAt ? g.endedAt - g.startedAt : scene.now - g.startedAt)}${g.endedAt ? "" : " so far"}</span>` : ""}</${phone ? "span" : "button"}>`;
  }).join("");
  // the line, in CPUs, over everything
  let line = "", band = "";
  if (enf) {
    const s = cpuSeries(hostId, scene, range);
    const runs = []; let cur = []; for (const p of s) { if (p.v == null) { if (cur.length) runs.push(cur); cur = []; } else cur.push(p); } if (cur.length) runs.push(cur);
    line = runs.map(rn => { const d = rn.map((q, i) => `${i ? "L" : "M"}${ax.x(q.t)},${yb((q.v / 100) * h.cpus)}`).join(" "); return `<path class="w-cline w-cline--halo" d="${d}"/><path class="w-cline" d="${d}"/>`; }).join("");
    const gap = s.find(q => q.v == null);
    if (gap) band = `<rect x="${ax.x(gap.t)}" y="0" width="${PX(ax.x1 - ax.x(gap.t))}" height="${Hh}" fill="url(#c${hostId}-h)" class="w-asleepband"/>`;
  } else band = `<rect x="${x0}" y="0" width="${Wp}" height="${Hh}" fill="url(#c${hostId}-h)" class="w-notmeasured"/>`;
  const outside = enf ? `<rect class="w-outside" x="${x0}" y="0" width="${Wp}" height="${PX((total - budget) * u)}"/>` : "";
  const budgetTop = enf ? (total - budget) * u : 0;
  const grid = (enf ? (phone ? [0, budget] : [0, budget, total]) : [0, total]).map(c => `<line class="w-grid" x1="${x0}" x2="${x0 + Wp + 8 + Wn}" y1="${yb(c)}" y2="${yb(c)}"/><text class="w-ax" x="${x0 - 6}" y="${yb(c) + (c === total ? 12 : 4)}" text-anchor="end">${c}</text>`).join("");
  const vg = ax.ticks.map(t => `<line class="w-vgrid" x1="${ax.x(t.t)}" x2="${ax.x(t.t)}" y1="0" y2="${Hh}"/>`).join("");
  const svg = `<svg class="w-svg w-lane__svg" width="${x0 + Wp + 8 + Wn}" height="${Hh}" viewBox="0 0 ${x0 + Wp + 8 + Wn} ${Hh}" aria-hidden="true"><defs><pattern id="c${hostId}-h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" class="w-hatch"/></pattern></defs>${outside}${vg}${grid}${band}<line class="w-now" x1="${ax.x1}" x2="${ax.x1}" y1="0" y2="${Hh}"/><rect class="w-nextzone" x="${x0 + Wp + 8}" y="${PX(budgetTop)}" width="${Wn}" height="${PX(Hh - budgetTop)}"/></svg>`;
  const overlay = enf ? `<svg class="w-svg w-lane__line" width="${x0 + Wp}" height="${Hh}" viewBox="0 0 ${x0 + Wp} ${Hh}" role="img" aria-label="${esc(h.name)} CPU over time, drawn over the blocks">${line}</svg>` : "";
  // next: queued grants, in order, bottom aligned, fixed width each (order, not time)
  const q = scene.grants.filter(g => g.host === hostId && g.state === "queued");
  const bw = phone ? 0 : Math.floor((Wn - 8) / 3) - 4;
  const next = q.map((g, i) => {
    const hgt = g.cpus * u - 2;
    return `<${phone ? "span" : "button type=\"button\""} class="w-blk w-bar w-bar--queued w-next ${openId === g.id ? "is-open" : ""}" style="left:${PX(x0 + Wp + 12 + i * (bw + 4))}px;width:${bw}px;top:${PX(Hh - g.cpus * u + 1)}px;height:${hgt}px" aria-label="Next ${i + 1}: ${esc(g.cmd)}, ${g.cpus} CPUs, waited ${dur(waited(g, scene.now))}" title="${esc(g.cmd)}">
<span class="w-blk__r1"><span class="w-bar__i h-num w-next__n">${i + 1}</span><span class="w-bar__t">${esc(g.cmd)}</span></span>${hgt >= 28 ? `<span class="w-blk__r2">${g.cpus} CPUs · waited ${dur(waited(g, scene.now))}</span>` : ""}${hgt >= 58 ? `<span class="w-blk__r2">${esc(agentName(g.agent))} · ${g.todo}</span>` : ""}</${phone ? "span" : "button"}>`;
  }).join("");
  const free = enf && !r.asleep ? budget - r.held : null;
  const freeMark = free ? `<span class="w-free" style="left:${PX(x0 + Wp + 12 + (q.length ? q.length : 0) * (bw + 4))}px;top:${PX(Hh - free * u)}px;height:${free * u}px;width:${bw}px"><span>${free} free</span></span>` : "";
  const asleepLbl = r.asleep ? `<span class="w-plot__lbl" style="left:${PX(ax.x(scene.now - 40))}px;top:6px">${k.ic("moon", 12)}Asleep since ${r.since}. No reading, not zero.</span>` : "";
  const notM = "";
  const sub = enf ? `${h.cpus} CPUs · ${h.setAside} set aside` : `Another machine · ${h.askedLimit} CPUs asked at once`;
  const rd = enf ? (r.asleep ? `<span class="w-lh__r">${k.ic("moon", 12)}Asleep since ${r.since}</span>` : `<span class="w-lh__r">${k.ic("gauge", 12)}CPU ${r.cpuNow}%</span><span class="w-lh__r ${r.level === "High" ? "w-lh__r--hi" : ""}">${k.ic("clock", 12)}Waiting for CPU: ${r.level}</span><span class="w-lh__r ${scene.ungranted[hostId] ? "w-lh__r--hi" : ""}">${k.ic("alert", 12)}${scene.ungranted[hostId] ? `${scene.ungranted[hostId]} without a grant` : "None without a grant"}</span>`) : `<span class="w-lh__r">${k.ic("eye", 12)}CPU not measured</span><span class="w-lh__r">${k.ic("layers", 12)}${r.held} of ${h.askedLimit} CPUs asked</span><span class="w-lh__r">${k.ic("eye", 12)}Without a grant: not visible</span>`;
  return { html: `<section class="w-lane" aria-label="${esc(h.name)}"><header class="w-lh"><h2 class="w-host__n h-mono">${esc(h.name)}</h2>${kindChip(k, h)}<span class="w-host__sub">${sub}</span><span class="h-grow"></span>${rd}</header>
<div class="w-lane__plot" style="width:${x0 + Wp + 8 + Wn}px;height:${Hh}px">${svg}<div class="w-lane__blocks" style="left:${x0}px;width:${Wp}px;height:${Hh}px">${blocks}</div>${overlay}<div class="w-lane__next">${phone ? "" : next}${phone ? "" : freeMark}</div>${asleepLbl}${notM}${enf ? `<span class="w-lane__tag" ${phone ? "hidden" : ""} style="left:${x0 + 6}px;top:${PX(budgetTop) + 3}px">${r.asleep ? "" : "Set aside"}</span>` : ""}${enf ? `<span class="w-lane__out" style="left:${x0 + 6}px;top:3px">Left for everything else</span>` : ""}</div></section>`, ax, Hh };
}

function axisRow(ax, Wp, Wn, x0 = 40) {
  return `<div class="w-xaxis w-xaxis--c" style="width:${x0 + Wp + 8 + Wn}px" aria-hidden="true">${ax.ticks.map(t => `<span style="left:${PX(ax.x(t.t))}px">${t.label}</span>`).join("")}<span class="w-xaxis__now" style="left:${PX(ax.x1)}px">now</span><span class="w-xaxis__next" style="left:${x0 + Wp + 12}px">Next, in order (no time promised)</span></div>`;
}

export function desktopC(ctx, scene, { open = null } = {}) {
  const k = kit(ctx), t = totals(scene);
  const Wp = 860, Wn = 360;
  const openG = open ? scene.grants.find(g => g.id === open) : null;
  const lanes = HOST_ORDER.map(id => lane(k, scene, id, { Wp, Wn, openId: open || "" }));
  const sumUn = Object.entries(scene.ungranted).filter(([, v]) => v).map(([id, v]) => `${v} on ${HOSTS[id].name}`).join(", ");
  const head = `<header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">Work</h1><span class="w-sum" role="group" aria-label="Summary"><span class="w-sum__i">${k.ic("progress", 16)}<b>${t.running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${t.queued}</b> next in line</span><span class="w-sum__i">${k.ic("alert", 16)}<b>${t.ungranted}</b> heavy ${t.ungranted === 1 ? "job" : "jobs"} seen without a grant${sumUn ? ` (${sumUn})` : ""}</span></span></div><div class="h-pagehead__a"><span class="w-when h-num">${scene.day}, ${fmt(scene.now)}</span>${rangeTabs(k, "1h")}${k.btn("Refresh", { v: "ghost", only: true, icon: k.ic("refresh", 18), cls: "h-refresh" })}</div></header>`;
  // the popover sits beside the opened block; a grant that is still waiting has no block in the past, so it points at its place in Next
  let pop = "";
  if (openG) pop = `<div class="w-pop w-pop--r popover" role="dialog" aria-label="Grant ${openG.id}" style="left:452px;top:300px"><div class="popover__dialog">${grantDetail(k, openG, scene, { cls: "w-detail--pop", compact: true })}</div></div>`;
  const body = `<div class="h-page w-page w-pc">${head}<div class="w-legendrow">${legend(k)}<span class="w-legendrow__x">${k.ic("moon", 12)}Hatched: asleep, or not measured</span></div><div class="w-scroll w-lanes"><div class="w-lanes__in">${lanes.map(l => l.html).join("")}${axisRow(lanes[0].ax, Wp, Wn)}${pop}</div></div></div>`;
  return desktop(ctx, { body, title: "Work", label: "Work" });
}

export function phoneC(ctx, scene, { open = null } = {}) {
  const k = kit(ctx), t = totals(scene);
  const Wp = 296, Wn = 0, u = 8;
  const openG = open ? scene.grants.find(g => g.id === open) : null;
  const lanes = HOST_ORDER.map(id => lane(k, scene, id, { Wp, Wn, u, x0: 30, phone: true }));
  const axis = `<div class="w-xaxis w-xaxis--m" style="width:${30 + Wp}px" aria-hidden="true">${lanes[0].ax.ticks.filter((_, i) => i % 2 === 0).map(tk => `<span style="left:${PX(lanes[0].ax.x(tk.t))}px">${tk.label}</span>`).join("")}<span class="w-xaxis__now" style="left:${PX(lanes[0].ax.x1)}px">now</span></div>`;
  const nextList = HOST_ORDER.map(id => { const q = scene.grants.filter(g => g.host === id && g.state === "queued"); return q.length ? `<section class="w-mq" aria-label="Next on ${esc(HOSTS[id].name)}"><h3 class="w-host__qh">Next on ${esc(HOSTS[id].name)} <span class="h-count">${q.length}</span></h3><ol class="w-qlist">${q.map((g, i) => `<li class="w-q w-q--next"><span class="w-q__n h-num">${i + 1}</span><div class="w-q__b"><div class="w-q__r1"><button type="button" class="w-q__cmd h-mono">${esc(g.cmd)}</button><span class="w-cpus h-num">${g.cpus} CPUs</span></div><div class="w-q__r2">${who(k, g)}<span class="h-grow"></span><span class="w-q__w h-num">${k.ic("clock", 12)}${dur(waited(g, scene.now))}</span></div></div></li>`).join("")}</ol></section>` : ""; }).join("");
  const sum = `<div class="w-sum w-sum--m"><span class="w-sum__i">${k.ic("progress", 16)}<b>${t.running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${t.queued}</b> next in line</span><span class="w-sum__i">${k.ic("alert", 16)}<b>${t.ungranted}</b> without a grant</span></div>`;
  const sheet = openG ? `<div class="w-sheet" role="dialog" aria-label="Grant ${openG.id}"><div class="w-sheet__grip" aria-hidden="true"></div>${grantDetail(k, openG, scene, { cls: "w-detail--sheet", close: true })}</div>` : "";
  const main = `${sum}<div class="w-mlanes">${lanes.map(l => l.html).join("")}${axis}</div><p class="w-mnote">The queue is in order, with no time promised.</p>${nextList}<div class="w-m__legend">${legend(k)}</div>`;
  return phone(ctx, k, { title: "Work", head: `<div class="h-mhead__row">${rangeTabs(k, "1h")}</div>`, main: main + sheet, cls: openG ? "w-m--sheet" : "" });
}

export const cssC = String.raw`
.w-lanes{gap:0}
.w-lanes__in{position:relative;display:flex;flex-direction:column;gap:var(--s2);padding-bottom:var(--s3)}
.w-lane{display:flex;flex-direction:column;gap:var(--s1)}
.w-lh{display:flex;align-items:center;gap:var(--s3);min-height:28px;flex-wrap:wrap}
.w-lh__r{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap;padding-left:var(--s3);border-left:1px solid var(--separator)}
.w-lh__r--hi{color:var(--foreground);font-weight:600;text-decoration:underline;text-underline-offset:3px}
.w-lane__plot{position:relative;border-radius:var(--r-md);background:var(--surface-secondary)}
.w-lane__svg,.w-lane__line{position:absolute;left:0;top:0}
.w-lane__line{pointer-events:none}
.w-lane__blocks{position:absolute;top:0}
.w-lane__next{position:absolute;inset:0}
.w-outside{fill:var(--foreground);fill-opacity:.06}
.w-nextzone{fill:var(--surface);fill-opacity:.7;stroke:var(--separator);stroke-width:1}
.w-cline{fill:none;stroke:var(--foreground);stroke-width:1.75;stroke-linejoin:round;stroke-linecap:round}
.w-cline--halo{stroke:var(--surface);stroke-width:5;stroke-opacity:.85}
.w-lane__tag,.w-lane__out{position:absolute;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2);pointer-events:none;background:var(--surface-secondary);padding:0 4px;border-radius:4px}
.w-blk{flex-direction:column;align-items:stretch;justify-content:flex-end;gap:1px;padding:3px 6px;border-radius:5px;text-align:left}
.w-blk__r1{display:flex;align-items:center;gap:5px;min-width:0;height:14px;flex:none}
.w-blk__r2{font-size:var(--fs-xs);line-height:1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.w-next{border-style:dashed}
.w-next__n{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:8px;border:1.5px solid var(--foreground);font-size:11px;font-weight:700}
.w-free{position:absolute;display:flex;align-items:flex-end;justify-content:center;border:1.5px dotted var(--muted);border-radius:5px;color:var(--ink-2);font-size:var(--fs-xs);padding:2px;overflow:hidden}
.w-xaxis--c,.w-xaxis--m{height:22px;margin-top:0}
.w-xaxis__next{transform:none!important;font-weight:600;color:var(--foreground)!important}
.w-legendrow{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2) var(--s4)}
.w-legendrow__x{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);color:var(--ink-2)}
.w-pop{position:absolute;z-index:5;width:340px}
.w-pop .popover__dialog{padding:0}
.w-detail--pop{background:var(--overlay)}
.w-mlanes{overflow-x:auto;padding-bottom:var(--s1)}
.w-mlanes .w-lane{margin-bottom:var(--s2)}
.w-mnote{font-size:var(--fs-xs);color:var(--ink-2)}
.w-sheet{position:absolute;left:0;right:0;bottom:56px;max-height:70%;overflow:auto;padding:var(--s2) var(--s2) var(--s3);background:var(--overlay);border-radius:var(--r-xl) var(--r-xl) 0 0;box-shadow:var(--overlay-shadow);z-index:6}
.w-sheet__grip{width:36px;height:4px;border-radius:2px;background:var(--default);margin:0 auto var(--s2)}
.w-detail--sheet{background:none;padding:var(--s2)}
.w-m--sheet{position:relative}
.w-m .w-lane__plot{border-radius:var(--r-md)}
.w-m .w-lh{gap:var(--s1) var(--s2)}
.w-m .w-lh__r{padding-left:0;border-left:0}
`;

export const cssC2 = String.raw`
.w-pop--r::after{content:"";position:absolute;right:-7px;bottom:34px;width:14px;height:14px;background:var(--overlay);transform:rotate(45deg);box-shadow:var(--overlay-shadow);z-index:-1}
.w-mlanes{flex:none;display:flex;flex-direction:column;gap:var(--s3)}
.w-m .w-q{align-items:center}
.w-m .w-q__n{align-self:center}
`;
