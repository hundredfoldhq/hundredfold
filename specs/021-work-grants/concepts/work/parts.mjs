// Shared pieces for the three Work page concepts: the time axis, hand-written SVG charts, grant bars, chips and the
// grant detail. Colour comes only from Hero tokens (see css.mjs); state is always an icon and a word as well as a style.
import { esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { HOSTS, HOST_ORDER, STATE, RANGES, PARTS, fmt, dur, hm, agentName, cpuSeries, cpuParts, countSeries, pressureSeries, hostReading, rng } from "./sample.mjs";

export const PX = (n) => Math.round(n * 10) / 10;

// ---- the time axis: now is the right edge
export function timeAxis(scene, range, x0, x1) {
  const R = RANGES[range], t1 = scene.now, t0 = t1 - R.span;
  const x = t => PX(x0 + ((t - t0) / (t1 - t0)) * (x1 - x0));
  const ticks = [];
  if (range === "1h") { for (let t = Math.ceil(t0 / 10) * 10; t < t1 - 3; t += 10) ticks.push({ t, label: fmt(t) }); }
  else if (range === "24h") { for (let t = Math.ceil(t0 / 180) * 180; t <= t1; t += 180) ticks.push({ t, label: fmt(t) }); }
  else { const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]; for (let t = Math.ceil(t0 / 1440) * 1440; t <= t1; t += 1440) ticks.push({ t, label: days[((Math.floor(t / 1440) + 5) % 7 + 7) % 7] }); }
  return { t0, t1, x, ticks, x0, x1 };
}

// ---- host and grant vocabulary
export const hostById = id => HOSTS[id];
export function kindChip(k, host, { short = false } = {}) {
  const enf = host.kind === "enforced";
  return k.chip(enf ? "Enforced" : "Asked, not enforced", { tone: "default", sm: true, icon: k.ic(enf ? "shield" : "hand", 12), cls: `w-kind w-kind--${host.kind}`, attrs: `title="${enf ? "The machine holds the limit. Hundredfold reads its CPU." : "Agents are asked to keep to the number of grants at once and an outside command runs the work. Hundredfold sees starts, ends and results, not this machine's CPU."}"` }) + (short ? "" : "");
}
export const stateChip = (k, s, label) => k.chip(label || STATE[s].label, { tone: STATE[s].tone, sm: true, icon: k.ic(STATE[s].icon, 12), cls: `w-st w-st--${s}` });
export const stateIcon = (k, s, size = 14) => `<span class="w-sic w-sic--${s}" role="img" aria-label="${STATE[s].label}">${k.ic(STATE[s].icon, size)}</span>`;

// who: the agent circle, name and the Todo id
export const who = (k, g) => `<span class="w-who">${k.circle(g.agent, agentName(g.agent))}<span class="w-who__n">${agentName(g.agent)}</span><span class="h-id">${g.todo}</span></span>`;

export const waited = (g, now) => (g.startedAt != null ? g.startedAt - g.queuedAt : now - g.queuedAt);
export const ran = (g, now) => (g.startedAt == null ? 0 : (g.endedAt ?? now) - g.startedAt);

export function legend(k) {
  return `<ul class="w-legend" aria-label="What the bars mean">${["queued", "running", "finished", "failed", "timed_out", "cancelled"].map(s => `<li><span class="w-key w-key--${s}" aria-hidden="true"></span>${stateIcon(k, s, 12)}<span>${STATE[s].label}</span></li>`).join("")}</ul>`;
}

// ---- hatch and dash definitions shared by the SVGs (ids are per chart)
const defs = id => `<defs><pattern id="${id}-s" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="6" class="w-tex"/></pattern><pattern id="${id}-c" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="2.5" cy="2.5" r="1" class="w-texdot"/></pattern><pattern id="${id}-g" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" class="w-texnone"/></pattern><pattern id="${id}-o" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" class="w-texnone"/></pattern><pattern id="${id}-h" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" class="w-hatch"/></pattern></defs>`;

// split a series at gaps (null) into runs of points
function runs(series) { const out = []; let cur = []; for (const p of series) { if (p.v == null) { if (cur.length) out.push(cur); cur = []; } else cur.push(p); } if (cur.length) out.push(cur); return out; }

// CPU over time, split four ways (grants, agent sessions, containers, everything else), stacked, in percent of the host.
// Each layer has its own texture as well as its own tone, so the split never depends on colour alone.
export const LAYERS = [["g", "w-L-g"], ["s", "w-L-s"], ["c", "w-L-c"], ["o", "w-L-o"]];
export function cpuChart(k, host, scene, range, { W, H = 84, x0 = 38, uid = "c", grid = true, budget = true, labels = true } = {}) {
  const h = HOSTS[host];
  const ax = timeAxis(scene, range, x0, W - 6);
  const parts = cpuParts(host, scene, range);
  const y = v => PX(3 + (1 - v / 100) * (H - 6));
  const rs = runs(parts);
  const layers = rs.map(r => LAYERS.map(([key, cls], li) => {
    const lo = q => LAYERS.slice(0, li).reduce((a, [kk]) => a + q[kk], 0), hi = q => lo(q) + q[key];
    const top = r.map(q => `${ax.x(q.t)},${y(hi(q))}`).join(" L"), bot = r.slice().reverse().map(q => `${ax.x(q.t)},${y(lo(q))}`).join(" L");
    return `<path class="w-lay ${cls}" d="M${top} L${bot}Z"/><path class="w-lay ${cls} w-lay--tex" fill="url(#${uid}-${key})" d="M${top} L${bot}Z"/>`;
  }).join("")).join("");
  const edge = rs.map(r => `<path class="w-total" d="${r.map((q, i) => `${i ? "L" : "M"}${ax.x(q.t)},${y(q.v)}`).join(" ")}"/>`).join("");
  const firstGap = parts.find(q => q.v == null);
  const band = firstGap ? `<rect x="${ax.x(firstGap.t)}" y="2" width="${PX(ax.x1 - ax.x(firstGap.t))}" height="${H - 4}" fill="url(#${uid}-h)" class="w-asleepband"/>` : "";
  const gridSvg = grid ? [0, 50, 100].map(v => `<line class="w-grid" x1="${x0}" x2="${ax.x1}" y1="${y(v)}" y2="${y(v)}"/>${labels ? `<text class="w-ax" x="${x0 - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>` : ""}`).join("") : "";
  const setPct = (h.setAside / h.cpus) * 100;
  const setLine = budget ? `<line class="w-setaside" x1="${x0}" x2="${ax.x1}" y1="${y(setPct)}" y2="${y(setPct)}"/>` : "";
  const vg = ax.ticks.map(t => `<line class="w-vgrid" x1="${ax.x(t.t)}" x2="${ax.x(t.t)}" y1="2" y2="${H - 2}"/>`).join("");
  const now = `<line class="w-now" x1="${ax.x1}" x2="${ax.x1}" y1="0" y2="${H}"/>`;
  return { ax, h: H, svg: `<svg class="w-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(h.name)} CPU over the last ${RANGES[range].label}, split into grants, agent sessions, containers and everything else${firstGap ? ", no reading from " + fmt(firstGap.t) : ""}">${defs(uid)}${vg}${gridSvg}${band}${layers}${setLine}${edge}${now}</svg>`, setPct, y };
}

// grants running (solid steps) and waiting (dashed steps), on the same time axis as the CPU
export function countsChart(k, series, ax, { W, H = 40, x0 = 38, max = null, label = "", places = null, uid = "n" } = {}) {
  const top = Math.max(max || 0, ...series.map(q => Math.max(q.run, q.wait)), 1);
  const y = v => PX(H - 3 - (v / top) * (H - 8));
  const stepPath = key => series.map((q, i) => `${i ? "L" : "M"}${ax.x(q.t)},${y(q[key])}${i < series.length - 1 ? ` L${ax.x(series[i + 1].t)},${y(q[key])}` : ""}`).join(" ");
  const runD = stepPath("run"), waitD = stepPath("wait");
  const vg = ax.ticks.map(t => `<line class="w-vgrid" x1="${ax.x(t.t)}" x2="${ax.x(t.t)}" y1="2" y2="${H - 2}"/>`).join("");
  const tickVals = [0, top].filter((v, i, a) => a.indexOf(v) === i);
  const yl = tickVals.map(v => `<line class="w-grid" x1="${x0}" x2="${ax.x1}" y1="${y(v)}" y2="${y(v)}"/><text class="w-ax" x="${x0 - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("");
  const lim = places ? `<line class="w-setaside" x1="${x0}" x2="${ax.x1}" y1="${y(places)}" y2="${y(places)}"/>` : "";
  return `<svg class="w-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}: grants running and waiting over the same time">${vg}${yl}${lim}<path class="w-cnt-run-a" d="${runD} L${ax.x(series[series.length - 1].t)},${y(0)} L${ax.x(series[0].t)},${y(0)}Z"/><path class="w-cnt-run" d="${runD}"/><path class="w-cnt-wait" d="${waitD}"/><line class="w-now" x1="${ax.x1}" x2="${ax.x1}" y1="0" y2="${H}"/></svg>`;
}
export function countsLegend(k, places = null) {
  return `<span class="w-cl"><span class="w-cl__k w-cl__k--run" aria-hidden="true"></span>Grants running</span><span class="w-cl"><span class="w-cl__k w-cl__k--wait" aria-hidden="true"></span>Waiting</span>${places ? `<span class="w-cl"><span class="w-cl__k w-cl__k--max" aria-hidden="true"></span>Most at once: ${places}</span>` : ""}`;
}
// the four-way split legend
export function splitLegend(k) {
  return `<ul class="w-legend w-split" aria-label="What the CPU is split into">${PARTS.map(p => `<li><span class="w-key w-key--${p.id}" aria-hidden="true"></span><span>${p.label}</span></li>`).join("")}</ul>`;
}

// An "asked, not enforced" host has no CPU to draw. It gets a hatched "not measured" band and, honestly labelled, the number of grants running (its limit is grants at once).
export function askedChart(k, host, scene, range, { W, H = 44, x0 = 38, uid = "p" } = {}) {
  const h = HOSTS[host], ax = timeAxis(scene, range, x0, W - 6);
  const lim = h.askedLimit, y = v => PX(H - 4 - (v / lim) * (H - 10));
  // step function of grants running at each minute
  const pts = []; const R = RANGES[range];
  for (let t = ax.t0; t <= ax.t1; t += Math.max(1, R.span / 120)) { let a = 0; for (const g of scene.grants) if (g.host === host && g.startedAt != null && t >= g.startedAt && t < (g.endedAt ?? scene.now + 1)) a += 1; pts.push({ t, a }); }
  let d = `M${ax.x(pts[0].t)},${y(0)}`; for (const q of pts) d += ` L${ax.x(q.t)},${y(q.a)}`; d += ` L${ax.x(pts[pts.length - 1].t)},${y(0)}Z`;
  const vg = ax.ticks.map(t => `<line class="w-vgrid" x1="${ax.x(t.t)}" x2="${ax.x(t.t)}" y1="2" y2="${H - 2}"/>`).join("");
  return { ax, h: H, svg: `<svg class="w-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(h.name)}: CPU is not measured. Grants running, asked to stay at ${lim} at once.">${defs(uid)}<rect x="${x0}" y="2" width="${PX(ax.x1 - x0)}" height="${H - 4}" fill="url(#${uid}-h)" class="w-notmeasured"/>${vg}<path class="w-asked" d="${d}"/><line class="w-setaside" x1="${x0}" x2="${ax.x1}" y1="${y(lim)}" y2="${y(lim)}"/><text class="w-ax" x="${x0 - 6}" y="${y(lim) + 4}" text-anchor="end">${lim}</text><text class="w-ax" x="${x0 - 6}" y="${y(0) + 3}" text-anchor="end">0</text><line class="w-now" x1="${ax.x1}" x2="${ax.x1}" y1="0" y2="${H}"/></svg>` };
}

// ---- grant bars on a shared time axis. Each grant draws a dashed "waited" part, then a solid "ran" part.
// returns { html, rows, height }. rowH and gap in px. Positions use the axis' x().
export function packRows(grants, now) {
  const items = grants.map(g => ({ g, a: g.queuedAt, b: g.endedAt ?? now })).sort((p, q) => p.a - q.a);
  const rows = [];
  for (const it of items) { let r = rows.findIndex(end => end <= it.a - 0.5); if (r < 0) { r = rows.length; rows.push(0); } rows[r] = it.b; it.row = r; }
  return { items, n: rows.length };
}
export function barsLayer(k, grants, scene, ax, { rowH = 20, gap = 3, x0 = 38, openId = "", minLabel = 56, inert = false } = {}) {
  const { items, n } = packRows(grants.filter(g => (g.endedAt ?? scene.now) >= ax.t0), scene.now);
  const html = items.map(({ g, row }) => {
    const top = row * (rowH + gap);
    const waitA = Math.max(g.queuedAt, ax.t0), waitB = g.startedAt ?? scene.now;
    const wait = (g.startedAt != null && waitB > waitA) ? `<span class="w-wait" style="left:${PX(ax.x(waitA) - x0)}px;width:${PX(Math.max(2, ax.x(waitB) - ax.x(waitA)))}px;top:${top}px;height:${rowH}px" title="Waited ${dur(waitB - g.queuedAt)}"></span>` : "";
    let run = "";
    if (g.startedAt != null) {
      const a = Math.max(g.startedAt, ax.t0), b = g.endedAt ?? scene.now;
      const w = Math.max(6, ax.x(b) - ax.x(a));
      const label = w >= minLabel;
      run = `<${inert ? "span role=\"img\"" : "button type=\"button\""} class="w-bar w-bar--${g.state} ${openId === g.id ? "is-open" : ""}" style="left:${PX(ax.x(a) - x0)}px;width:${PX(w)}px;top:${top}px;height:${rowH}px" aria-label="${esc(g.cmd)}, ${STATE[g.state].label}, ${g.cpus} CPUs, ${esc(agentName(g.agent))}, ${g.todo}" title="${esc(g.cmd)} · ${STATE[g.state].label} · ${g.cpus} CPUs">${w >= 22 ? `<span class="w-bar__i">${k.ic(STATE[g.state].icon, 12)}</span>` : ""}${label ? `<span class="w-bar__t">${esc(g.cmd)}</span>` : ""}${w >= 150 ? `<span class="w-bar__c h-num">${g.cpus} CPUs</span>` : ""}</${inert ? "span" : "button"}>`;
    } else {
      // still waiting: a dashed bar to now, with the queue icon and the command
      const w = Math.max(6, ax.x(scene.now) - ax.x(waitA));
      run = `<${inert ? "span role=\"img\"" : "button type=\"button\""} class="w-bar w-bar--queued ${openId === g.id ? "is-open" : ""}" style="left:${PX(ax.x(waitA) - x0)}px;width:${PX(w)}px;top:${top}px;height:${rowH}px" aria-label="${esc(g.cmd)}, waiting, ${g.cpus} CPUs, ${esc(agentName(g.agent))}, ${g.todo}" title="${esc(g.cmd)} · waiting · ${g.cpus} CPUs"><span class="w-bar__i">${k.ic("dashed", 12)}</span>${w >= minLabel ? `<span class="w-bar__t">${esc(g.cmd)}</span>` : ""}</${inert ? "span" : "button"}>`;
    }
    return wait + run;
  }).join("");
  return { html: `<div class="w-bars" style="margin-left:${x0}px;height:${n * (rowH + gap)}px">${html}</div>`, n, height: n * (rowH + gap) };
}

export function axisLabels(ax, { x0 = 38 } = {}) {
  return `<div class="w-xaxis" aria-hidden="true">${ax.ticks.map(t => `<span style="left:${PX(ax.x(t.t))}px">${t.label}</span>`).join("")}<span class="w-xaxis__now" style="left:${PX(ax.x1)}px">now</span></div>`;
}

// ---- queue rows (host first uses it per host; the others list every host)
export function queueRow(k, g, scene, { host = false, n = null, open = false, tag = "li", why = true } = {}) {
  const h = HOSTS[g.host];
  return `<${tag} class="w-q ${open ? "is-open" : ""}"><span class="w-q__n h-num" aria-label="Place ${g.ahead + 1} in line">${n ?? g.ahead + 1}</span><div class="w-q__b">
<div class="w-q__r1"><button type="button" class="w-q__cmd h-mono" title="${esc(g.cmd)}">${esc(g.cmd)}</button><span class="w-cpus h-num">${g.cpus} CPUs</span></div>
<div class="w-q__r2">${who(k, g)}${host ? `<span class="w-q__host">${esc(h.name)}</span>` : ""}<span class="h-grow"></span><span class="w-q__w h-num">${k.ic("clock", 12)}Waited ${dur(waited(g, scene.now))}</span></div>
${why ? `<p class="w-q__why">${esc(g.why)}</p>` : ""}</div></${tag}>`;
}

export function runRow(k, g, scene, { host = false, open = false } = {}) {
  const h = HOSTS[g.host];
  return `<li class="w-q w-q--run ${open ? "is-open" : ""}"><span class="w-q__n w-q__n--run" role="img" aria-label="Running">${k.ic("progress", 13)}</span><div class="w-q__b">
<div class="w-q__r1"><button type="button" class="w-q__cmd h-mono" title="${esc(g.cmd)}">${esc(g.cmd)}</button><span class="w-cpus h-num">${g.cpus} CPUs</span></div>
<div class="w-q__r2">${who(k, g)}${host ? `<span class="w-q__host">${esc(h.name)}</span>` : ""}<span class="h-grow"></span><span class="w-q__w h-num">${k.ic("clock", 12)}Running ${dur(ran(g, scene.now))}</span></div></div></li>`;
}

// ---- the grant detail, used docked (A), inline (B) and in a popover (C)
export function grantDetail(k, g, scene, { cls = "", close = true, heading = true, compact = false } = {}) {
  const h = HOSTS[g.host], enf = h.kind === "enforced", w = waited(g, scene.now), r = ran(g, scene.now);
  const start = g.startedAt != null;
  const held = g.cpus;
  const cpuLine = !start ? `<dt>CPU time</dt><dd class="h-quiet">Not started</dd>` : enf
    ? `<dt>CPU time used</dt><dd><div class="w-use"><span class="w-use__bar" role="meter" aria-valuemin="0" aria-valuemax="${held * Math.max(r, 1)}" aria-valuenow="${g.cpuTime}" aria-label="CPU time used ${dur(g.cpuTime)} of ${dur(held * r)} held"><span style="width:${Math.min(100, (g.cpuTime / Math.max(1, held * r)) * 100).toFixed(0)}%"></span></span><span class="h-num">${dur(g.cpuTime)} of ${dur(held * r)} held</span></div></dd>`
    : `<dt>CPU time used</dt><dd><span class="w-notm">${k.ic("eye", 14)}Not measured</span><span class="h-quiet">${compact ? "" : " · this machine's CPU is not visible to Hundredfold"}</span></dd>`;
  const holdRow = enf
    ? (start ? `<dt>CPUs held</dt><dd><span class="h-num">${held}</span> of ${h.setAside} set aside. ${compact ? "Held by the machine." : "The machine holds this limit."}</dd>` : `<dt>CPUs asked for</dt><dd><span class="h-num">${held}</span> of ${h.setAside} set aside. Held once it starts.</dd>`)
    : `<dt>CPUs asked for</dt><dd><span class="h-num">${held}</span></dd><dt>Limit</dt><dd>Up to ${h.askedLimit} grants at once. ${compact ? "Asked, not enforced." : "Agents are asked to keep to it; it is not enforced."}</dd>`;
  const steps = `<ol class="w-steps" aria-label="Progress">
<li class="is-done"><span class="w-steps__d">${k.ic("check", 12)}</span><span><b>Asked</b> ${fmt(g.queuedAt)}</span></li>
<li class="${start ? "is-done" : "is-now"}"><span class="w-steps__d">${start ? k.ic("check", 12) : k.ic("dashed", 12)}</span><span><b>${start ? "Started" : "Waiting"}</b> ${start ? fmt(g.startedAt) + ` · after ${dur(w)}` : `${dur(w)} so far`}</span></li>
<li class="${g.endedAt ? "is-done" : start ? "is-now" : ""}"><span class="w-steps__d">${g.endedAt ? k.ic(STATE[g.state].icon, 12) : start ? k.ic("progress", 12) : ""}</span><span><b>${g.endedAt ? STATE[g.state].label : start ? "Running" : "Not started"}</b> ${g.endedAt ? fmt(g.endedAt) + ` · ran ${dur(r)}` : start ? `${dur(r)} so far` : ""}</span></li></ol>`;
  const out = g.exit ? `<h4 class="w-d__h">Result</h4><p class="w-d__res">${esc(g.exit)}</p>` : "";
  const acts = g.state === "running" || g.state === "queued" ? k.btn(g.state === "queued" ? "Withdraw request" : "Cancel run", { v: "danger-soft", icon: k.ic("stop", 14) }) : "";
  return `<section class="w-detail ${cls}" aria-label="Grant ${g.id}">
${heading ? `<header class="w-d__head"><div class="w-d__t"><span class="h-id">${g.id}</span>${stateChip(k, g.state)}<span class="h-grow"></span>${close ? k.btn("Close details", { v: "ghost", only: true, icon: k.ic("x", 16), cls: "w-d__x" }) : ""}</div><h3 class="w-d__cmd h-mono">${esc(g.cmd)}</h3></header>` : ""}
${compact ? "" : steps}
<dl class="w-dl"><dt>Agent</dt><dd>${who(k, g)}</dd><dt>Todo</dt><dd><a class="w-a" href="#"><span class="h-id">${g.todo}</span></a></dd><dt>Machine</dt><dd><span class="w-d__host">${esc(h.name)}</span> ${kindChip(k, h)}</dd>${holdRow}<dt>Time waiting</dt><dd class="h-num">${dur(w)}${start ? "" : " so far"}</dd><dt>Time running</dt><dd class="h-num">${start ? dur(r) + (g.endedAt ? "" : " so far") : "Not started"}</dd>${cpuLine}${!start && g.why ? `<dt>Why it waits</dt><dd>${esc(g.why)}</dd><dt>Place in line</dt><dd class="h-num">${g.ahead + 1} on ${esc(h.name)}${g.ahead ? `, behind ${g.ahead} other${g.ahead > 1 ? "s" : ""}` : ", next"}</dd>` : ""}</dl>
${compact ? "" : out}${acts ? `<div class="w-d__acts">${acts}${k.btn("Open the session", { v: "tertiary", icon: k.ic("chat", 14) })}</div>` : `<div class="w-d__acts">${k.btn("Open the session", { v: "tertiary", icon: k.ic("chat", 14) })}</div>`}
</section>`;
}

// ---- summary numbers
export function totals(scene) {
  const run = scene.grants.filter(g => g.state === "running"), q = scene.grants.filter(g => g.state === "queued");
  return { running: run.length, queued: q.length };
}

// ---- range control: a segmented tab strip of Hero's own tabs
export const rangeTabs = (k, sel = "1h") => k.tabs(Object.entries(RANGES).map(([id, r]) => ({ label: r.label, selected: id === sel })), { label: "Time range", cls: "w-range" });

// host reading chips: CPU now, waiting for CPU, agent sessions against their shared limit, containers
export function readings(k, host, scene) {
  const r = hostReading(host, scene), h = r.host;
  const chip = (icon, label, value, extra = "") => `<span class="w-read ${extra}"><span class="w-read__l">${k.ic(icon, 12)}${label}</span><span class="w-read__v h-num">${value}</span></span>`;
  const f1 = v => (Math.round(v * 10) / 10).toString();
  if (h.kind === "cooperative") return [chip("eye", "CPU", "Not measured", "w-read--no"), chip("layers", "Grants now", `${r.run.length} of ${h.askedLimit}`), chip("eye", "Sessions and containers", "Not visible", "w-read--no")].join("");
  if (r.asleep) return [chip("moon", "Asleep since", r.since, "w-read--sleep"), chip("clock", "CPU", "No reading", "w-read--no"), chip("eye", "Sessions and containers", "No reading", "w-read--no")].join("");
  const cont = h.containers.mode === "limited" ? chip("layers", `Containers share ${h.containers.cpus} CPUs`, `${f1(r.cNow)} in use`) : chip("alert", "Containers", `Not limited · ${f1(r.cNow)} in use`, "w-read--warn");
  return [chip("gauge", "CPU now", `${r.cpuNow}%`), chip("clock", "Waiting for CPU", `${r.level} · ${r.press}%`, r.level === "High" ? "w-read--high" : ""), chip("bot", "Agent sessions", `${f1(r.sNow)} of ${h.sessions} CPUs`), cont].join("");
}
export { HOST_ORDER, HOSTS, STATE, RANGES, fmt, dur, hm, agentName, hostReading, esc, rng };
