// Concept C, Schedule first: the page is one lane chart. Each machine is a lane as tall as its CPU budget; grants are
// blocks stacked by the CPUs they hold; the CPU line is laid over them; a "now" line splits the past (a time axis)
// from what comes next (the queue, in order, with no time promised).
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { HOST_ORDER, HOSTS, STATE, fmt, dur, cpuParts, countSeries, hostReading, agentName } from "./sample.mjs";
import { timeAxis, kindChip, legend, grantDetail, totals, rangeTabs, countsChart, countsLegend, splitLegend, PX, who, waited } from "./parts.mjs";
import { splitText } from "./a.mjs";
import { desktop, phone } from "./shell.mjs";

const U = 5.6; // px per CPU in a desktop lane
const f1 = v => (Math.round(v * 10) / 10).toString();

// first-fit stacking: each grant gets a bottom offset (in CPUs) that is free for its whole time
function stack(grants, now, budget, w = g => g.cpus) {
  const placed = [];
  for (const g of [...grants].sort((a, b) => a.startedAt - b.startedAt)) {
    const a = g.startedAt, b = g.endedAt ?? now + 1;
    let off = 0;
    for (; off <= budget - w(g); off++) {
      const clash = placed.some(p => p.a < b && a < p.b && p.off < off + w(g) && off < p.off + w(p.g));
      if (!clash) break;
    }
    placed.push({ g, a, b, off });
  }
  return placed;
}

// the zones of a host, bottom to top, each as tall as its share of the CPUs. The grants zone holds the blocks; the others
// hold what that share is being used for. A container share with no limit is not a zone of its own.
function zonesOf(h) {
  if (h.kind !== "enforced") return [];
  if (h.containers.mode === "limited") return [
    { key: "g", label: "Grants", size: h.setAside }, { key: "s", label: "Agent sessions", size: h.sessions },
    { key: "c", label: "Containers", size: h.containers.cpus }, { key: "o", label: "Kept free", size: h.kept } ];
  return [{ key: "g", label: "Grants", size: h.setAside }, { key: "s", label: "Agent sessions", size: h.sessions },
    { key: "co", label: "Containers (not limited) and everything else", size: h.cpus - h.setAside - h.sessions }];
}

function lane(k, scene, hostId, { Wp, Wn, u = U, x0 = 40, range = "1h", openId = "", phone = false }) {
  const h = HOSTS[hostId], enf = h.kind === "enforced", r = hostReading(hostId, scene);
  const zones = zonesOf(h);
  const uc = g => (enf ? g.cpus : 1), total = enf ? h.cpus : h.askedLimit, budget = enf ? h.setAside : h.askedLimit;
  const ax = timeAxis(scene, range, x0, x0 + Wp);
  const Hh = Math.max(total * u, enf ? 0 : 44), yb = c => PX(Hh - c * (Hh / total));
  const un = Hh / total; // px per CPU
  const grants = scene.grants.filter(g => g.host === hostId && g.startedAt != null && (g.endedAt ?? scene.now) >= ax.t0);
  const placed = stack(grants, scene.now, budget, uc);
  const blocks = placed.map(({ g, off }) => {
    const a = Math.max(g.startedAt, ax.t0), b = g.endedAt ?? scene.now;
    const w = Math.max(6, ax.x(b) - ax.x(a)), hgt = uc(g) * un - 2;
    const two = hgt >= 34 && w > 90, three = hgt >= 52 && w > 90;
    return `<${phone ? "span role=\"img\"" : "button type=\"button\""} class="w-blk w-bar w-bar--${g.state} ${openId === g.id ? "is-open" : ""}" style="left:${PX(ax.x(a) - x0)}px;width:${PX(w - 1)}px;top:${PX(Hh - (off + uc(g)) * un + 1)}px;height:${hgt}px" aria-label="${esc(g.cmd)}, ${STATE[g.state].label}, ${g.cpus} CPUs, ${esc(agentName(g.agent))}, ${g.todo}" title="${esc(g.cmd)} · ${g.cpus} CPUs">
<span class="w-blk__r1">${w >= 24 ? `<span class="w-bar__i">${k.ic(STATE[g.state].icon, 12)}</span>` : ""}${w >= 60 ? `<span class="w-bar__t">${esc(g.cmd)}</span>` : ""}</span>${two ? `<span class="w-blk__r2">${esc(agentName(g.agent))} · ${g.todo}${g.cpus && !phone ? ` · ${g.cpus} CPUs` : ""}</span>` : ""}${three ? `<span class="w-blk__r2">${dur(g.endedAt ? g.endedAt - g.startedAt : scene.now - g.startedAt)}${g.endedAt ? "" : " so far"}</span>` : ""}</${phone ? "span" : "button"}>`;
  }).join("");
  // zones: usage areas inside each share (enforced hosts)
  let zoneSvg = "", zoneLbl = "", gline = "", band = "";
  const uid = "c" + hostId;
  if (enf) {
    const parts = cpuParts(hostId, scene, range), rs = [];
    let cur = []; for (const p of parts) { if (p.v == null) { if (cur.length) rs.push(cur); cur = []; } else cur.push(p); } if (cur.length) rs.push(cur);
    let base = 0;
    for (const z of zones) {
      const y0 = yb(base), y1 = yb(base + z.size);
      const use = q => (z.key === "co" ? q.c + q.o : q[z.key]) / 100 * h.cpus;
      zoneSvg += `<rect class="w-zone w-zone--${z.key}" x="${x0}" y="${y1}" width="${Wp}" height="${PX(y0 - y1)}"/>`;
      if (z.key !== "g") for (const rn of rs) {
        const d = `M${ax.x(rn[0].t)},${y0} ` + rn.map(q => `L${ax.x(q.t)},${yb(base + Math.min(z.size, use(q)))}`).join(" ") + ` L${ax.x(rn[rn.length - 1].t)},${y0}Z`;
        const cls = z.key === "co" ? "w-L-c" : `w-L-${z.key}`, tex = z.key === "co" ? "c" : z.key;
        zoneSvg += `<path class="w-lay ${cls}" d="${d}"/><path class="w-lay ${cls} w-lay--tex" fill="url(#${uid}-${tex})" d="${d}"/>`;
      } else gline = rs.map(rn => { const d = rn.map((q, i) => `${i ? "L" : "M"}${ax.x(q.t)},${yb(Math.min(z.size, use(q)))}`).join(" "); return `<path class="w-cline w-cline--halo" d="${d}"/><path class="w-cline" d="${d}"/>`; }).join("");
      zoneSvg += `<line class="w-grid" x1="${x0}" x2="${x0 + Wp + 8 + Wn}" y1="${y1}" y2="${y1}"/>${!phone || (y0 - y1) >= 14 ? `<text class="w-ax" x="${x0 - 6}" y="${PX(+y1 + 4)}" text-anchor="end">${base + z.size}</text>` : ""}`;
      if (!phone && z.key !== "g" && (y0 - y1) >= 20) {
        const nowU = z.key === "g" ? r.run.length * h.perGrant : z.key === "s" ? r.sNow : z.key === "c" ? r.cNow : z.key === "co" ? (r.cNow || 0) + (r.parts ? r.parts.o / 100 * h.cpus : 0) : (r.parts ? r.parts.o / 100 * h.cpus : 0);
        const txt = r.asleep ? `${z.label} · ${z.size}` : z.key === "g" ? `Grants · ${z.size} CPUs for ${h.places === 1 ? "one at a time" : `${h.places} at once`}` : z.key === "co" ? `${z.label} · ${f1(nowU)} in use` : `${z.label} · ${f1(nowU ?? 0)} of ${z.size}`;
        zoneLbl += `<span class="w-lane__tag" style="left:${x0 + 6}px;top:${PX(+y1 + 2)}px">${esc(txt)}</span>`;
      }
      base += z.size;
    }
    zoneSvg += `<text class="w-ax" x="${x0 - 6}" y="${yb(0) - 2}" text-anchor="end">0</text>`;
    const gap = parts.find(q => q.v == null);
    if (gap) band = `<rect x="${ax.x(gap.t)}" y="0" width="${PX(ax.x1 - ax.x(gap.t))}" height="${Hh}" fill="url(#${uid}-h)" class="w-asleepband"/>`;
  } else band = `<rect x="${x0}" y="0" width="${Wp}" height="${Hh}" fill="url(#${uid}-h)" class="w-notmeasured"/>`;
  const vg = ax.ticks.map(t => `<line class="w-vgrid" x1="${ax.x(t.t)}" x2="${ax.x(t.t)}" y1="0" y2="${Hh}"/>`).join("");
  const W2 = x0 + Wp + 8 + Wn;
  const svg = `<svg class="w-svg w-lane__svg" width="${W2}" height="${Hh}" viewBox="0 0 ${W2} ${Hh}" aria-hidden="true">${defsFor(uid)}${vg}${zoneSvg}${band}<line class="w-now" x1="${ax.x1}" x2="${ax.x1}" y1="0" y2="${Hh}"/><rect class="w-nextzone" x="${x0 + Wp + 8}" y="0" width="${Wn}" height="${Hh}"/></svg>`;
  const overlay = enf ? `<svg class="w-svg w-lane__line" width="${x0 + Wp}" height="${Hh}" viewBox="0 0 ${x0 + Wp} ${Hh}" role="img" aria-label="${esc(h.name)} CPU used by grants, drawn over the blocks">${gline}</svg>` : "";
  // next: the queue as slots, in order: bottom to top, then the next column
  const q = scene.grants.filter(g => g.host === hostId && g.state === "queued");
  const perCol = enf ? h.places : 2, colW = phone ? 0 : Math.floor((Wn - 12) / 3) - 4;
  const next = phone ? "" : q.map((g, i) => {
    const col = Math.floor(i / perCol), row = i % perCol, hgt = uc(g) * un - 2;
    return `<button type="button" class="w-blk w-bar w-bar--queued w-next ${openId === g.id ? "is-open" : ""}" style="left:${PX(x0 + Wp + 12 + col * (colW + 4))}px;width:${colW}px;top:${PX(Hh - (row + 1) * uc(g) * un + 1)}px;height:${hgt}px" aria-label="Next ${i + 1}: ${esc(g.cmd)}, ${g.cpus} CPUs, waited ${dur(waited(g, scene.now))}" title="${esc(g.cmd)}">
<span class="w-blk__r1"><span class="w-bar__i h-num w-next__n">${i + 1}</span><span class="w-bar__t">${esc(g.cmd)}</span></span>${hgt >= 34 ? `<span class="w-blk__r2">${esc(agentName(g.agent))} · waited ${dur(waited(g, scene.now))}</span>` : ""}</button>`;
  }).join("");
  const freePl = enf && !r.asleep && !phone ? h.places - r.run.length : 0;
  const freeMark = freePl > 0 && !q.length ? `<span class="w-free" style="left:${x0 + Wp + 12}px;top:${PX(Hh - freePl * h.perGrant * un)}px;height:${PX(freePl * h.perGrant * un)}px;width:${colW}px"><span>${freePl} ${freePl === 1 ? "place" : "places"} free</span></span>` : "";
  const asleepLbl = r.asleep ? `<span class="w-plot__lbl" style="left:${PX(ax.x(scene.now - 40))}px;top:6px">${k.ic("moon", 12)}Asleep since ${r.since}. No reading, not zero.</span>` : "";
  const sub = enf ? splitText(h) : splitText(h);
  const f = v => f1(v ?? 0);
  const rd = enf ? (r.asleep ? `<span class="w-lh__r">${k.ic("moon", 12)}Asleep since ${r.since}</span>` : `<span class="w-lh__r">${k.ic("gauge", 12)}CPU ${r.cpuNow}%</span><span class="w-lh__r ${r.level === "High" ? "w-lh__r--hi" : ""}">${k.ic("clock", 12)}Waiting for CPU: ${r.level}</span><span class="w-lh__r ${h.containers.mode === "unlimited" ? "w-lh__r--hi" : ""}">${k.ic(h.containers.mode === "limited" ? "layers" : "alert", 12)}${h.containers.mode === "limited" ? `Containers share ${h.containers.cpus} CPUs` : "Containers not limited"}</span>`) : `<span class="w-lh__r">${k.ic("eye", 12)}CPU not measured</span><span class="w-lh__r">${k.ic("layers", 12)}${r.run.length} of ${h.askedLimit} grants, asked not enforced</span><span class="w-lh__r">${k.ic("eye", 12)}Sessions and containers: not visible</span>`;
  return { html: `<section class="w-lane" aria-label="${esc(h.name)}"><header class="w-lh"><h2 class="w-host__n h-mono">${esc(h.name)}</h2>${kindChip(k, h)}<span class="w-host__sub">${esc(sub)}</span><span class="h-grow"></span>${rd}</header>
<div class="w-lane__plot" style="width:${W2}px;height:${Hh}px">${svg}<div class="w-lane__blocks" style="left:${x0}px;width:${Wp}px;height:${Hh}px">${blocks}</div>${overlay}<div class="w-lane__next">${next}${freeMark}</div>${asleepLbl}${zoneLbl}</div></section>`, ax, Hh };
}

const defsFor = id => `<defs><pattern id="${id}-h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" class="w-hatch"/></pattern><pattern id="${id}-s" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="6" class="w-tex"/></pattern><pattern id="${id}-c" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="2.5" cy="2.5" r="1" class="w-texdot"/></pattern><pattern id="${id}-o" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" class="w-texnone"/></pattern></defs>`;

function axisRow(ax, Wp, Wn, x0 = 40) {
  return `<div class="w-xaxis w-xaxis--c" style="width:${x0 + Wp + 8 + Wn}px" aria-hidden="true">${ax.ticks.map(t => `<span style="left:${PX(ax.x(t.t))}px">${t.label}</span>`).join("")}<span class="w-xaxis__now" style="left:${PX(ax.x1)}px">now</span><span class="w-xaxis__next" style="left:${x0 + Wp + 12}px">Next, in order (no time promised)</span></div>`;
}

// grants running and waiting, all machines, on the lanes' own time axis
function countsStrip(k, scene, ax, { Wp, Wn, x0 = 40, H = 44 }) {
  const t = totals(scene);
  const svg = countsChart(k, countSeries(scene, null, "1h"), ax, { W: x0 + Wp + 6, H, x0, max: 5, label: "All machines" });
  return `<section class="w-cstrip" aria-label="Grants running and waiting"><div class="w-cstrip__plot" style="width:${x0 + Wp + 8 + Wn}px"><div class="w-cstrip__svg">${svg}</div><div class="w-cstrip__next"><b>${t.running}</b> running · <b>${t.queued}</b> waiting now</div></div><div class="w-cnt__l">${countsLegend(k)}<span class="w-cl">All machines</span></div></section>`;
}

const legendBlock = k => `<div class="w-legendrow">${legend(k)}</div><div class="w-legendrow">${splitLegend(k)}<span class="w-legendrow__x">${k.ic("moon", 12)}A gap, or a hatched band: no reading (asleep, idle so long that measuring stopped, or not measured). Never zero.</span></div>`;

export function desktopC(ctx, scene, { open = null } = {}) {
  const k = kit(ctx), t = totals(scene);
  const Wp = 840, Wn = 380;
  const openG = open ? scene.grants.find(g => g.id === open) : null;
  const lanes = HOST_ORDER.map(id => lane(k, scene, id, { Wp, Wn, openId: open || "" }));
  const enfs = HOST_ORDER.filter(id => HOSTS[id].kind === "enforced" && scene.sessionsUse[id] != null);
  const sUse = enfs.reduce((a, id) => a + scene.sessionsUse[id], 0), sLim = enfs.reduce((a, id) => a + HOSTS[id].sessions, 0);
  const head = `<header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">Work</h1><span class="w-sum" role="group" aria-label="Summary"><span class="w-sum__i">${k.ic("progress", 16)}<b>${t.running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${t.queued}</b> next in line</span><span class="w-sum__i">${k.ic("bot", 16)}Agent sessions use <b class="h-num">${f1(sUse)}</b> of ${sLim} CPUs</span></span></div><div class="h-pagehead__a"><span class="w-when h-num">${scene.day}, ${fmt(scene.now)}</span>${rangeTabs(k, "1h")}${k.btn("Refresh", { v: "ghost", only: true, icon: k.ic("refresh", 18), cls: "h-refresh" })}</div></header>`;
  let pop = "";
  if (openG) pop = `<div class="w-pop w-pop--r popover" role="dialog" aria-label="Grant ${openG.id}" style="left:${open === "G-4812" ? 560 : 300}px;top:${open === "G-4812" ? 300 : 120}px"><div class="popover__dialog">${grantDetail(k, openG, scene, { cls: "w-detail--pop", compact: true })}</div></div>`;
  const body = `<div class="h-page w-page w-pc">${head}${legendBlock(k)}<div class="w-scroll w-lanes"><div class="w-lanes__in">${lanes.map(l => l.html).join("")}${countsStrip(k, scene, lanes[0].ax, { Wp, Wn })}${axisRow(lanes[0].ax, Wp, Wn)}${pop}</div></div></div>`;
  return desktop(ctx, { body, title: "Work", label: "Work" });
}

export function phoneC(ctx, scene, { open = null } = {}) {
  const k = kit(ctx), t = totals(scene);
  const Wp = 292, Wn = 0, u = 2.4;
  const openG = open ? scene.grants.find(g => g.id === open) : null;
  const lanes = HOST_ORDER.map(id => lane(k, scene, id, { Wp, Wn, u, x0: 30, phone: true }));
  const axis = `<div class="w-xaxis w-xaxis--m" style="width:${30 + Wp}px" aria-hidden="true">${lanes[0].ax.ticks.filter((_, i) => i % 2 === 0).map(tk => `<span style="left:${PX(lanes[0].ax.x(tk.t))}px">${tk.label}</span>`).join("")}<span class="w-xaxis__now" style="left:${PX(lanes[0].ax.x1)}px">now</span></div>`;
  const cnt = `<div class="w-cstrip w-cstrip--m">${countsChart(k, countSeries(scene, null, "1h"), lanes[0].ax, { W: 30 + Wp + 6, H: 40, x0: 30, max: 5, label: "All machines" })}<div class="w-cnt__l w-cnt__l--m">${countsLegend(k)}</div></div>`;
  const nextList = HOST_ORDER.map(id => { const q = scene.grants.filter(g => g.host === id && g.state === "queued"); return q.length ? `<section class="w-mq" aria-label="Next on ${esc(HOSTS[id].name)}"><h3 class="w-host__qh">Next on ${esc(HOSTS[id].name)} <span class="h-count">${q.length}</span></h3><p class="w-host__why">${k.ic("clock", 12)}${esc(q[0].why)}</p><ol class="w-qlist">${q.map((g, i) => `<li class="w-q w-q--next"><span class="w-q__n h-num">${i + 1}</span><div class="w-q__b"><div class="w-q__r1"><button type="button" class="w-q__cmd h-mono">${esc(g.cmd)}</button><span class="w-cpus h-num">${g.cpus} CPUs</span></div><div class="w-q__r2">${who(k, g)}<span class="h-grow"></span><span class="w-q__w h-num">${k.ic("clock", 12)}${dur(waited(g, scene.now))}</span></div></div></li>`).join("")}</ol></section>` : ""; }).join("");
  const sum = `<div class="w-sum w-sum--m"><span class="w-sum__i">${k.ic("progress", 16)}<b>${t.running}</b> running</span><span class="w-sum__i">${k.ic("dashed", 16)}<b>${t.queued}</b> next in line</span></div>`;
  const sheet = openG ? `<div class="w-sheet" role="dialog" aria-label="Grant ${openG.id}"><div class="w-sheet__grip" aria-hidden="true"></div>${grantDetail(k, openG, scene, { cls: "w-detail--sheet", close: true })}</div>` : "";
  const main = `${sum}<div class="w-mlanes">${lanes.map(l => l.html).join("")}${cnt}${axis}</div><p class="w-mnote">Each lane is split as its machine is: from the bottom, grants, agent sessions, containers, kept free. The queue is in order, with no time promised.</p>${nextList}<div class="w-m__legend">${legend(k)}${splitLegend(k)}</div>`;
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
.w-cline{fill:none;stroke:var(--foreground);stroke-width:1.25;stroke-linejoin:round;stroke-linecap:round}
.w-cline--halo{stroke:var(--surface);stroke-width:3;stroke-opacity:.8}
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

export const cssC3 = String.raw`
.w-zone--g{fill:var(--surface-secondary)}
.w-zone--s,.w-zone--c,.w-zone--o,.w-zone--co{fill:var(--surface)}
.w-cstrip{display:flex;flex-direction:column;gap:2px;margin-top:var(--s1)}
.w-cstrip__plot{position:relative;display:flex}
.w-cstrip__next{position:absolute;right:0;top:0;bottom:0;display:flex;align-items:center;padding-left:var(--s3);font-size:var(--fs-sm);color:var(--ink-2);width:380px}
.w-cstrip__next b{color:var(--foreground);margin-right:4px}
.w-cstrip--m{margin-top:var(--s2)}
.w-cnt__l--m{padding-left:30px}
`;
