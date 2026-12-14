import { esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { calIcon as li, calToMin as toMin } from "./calendar.mjs";

// Hero · Advanced: the Calendar section sidebar (desktop) and the pieces the phone home shares with it.
// With the Calendar rail item current the shell shows this sidebar in the same slot, width and surface as the
// Chats and Consoles sidebars (`shell({ sidebar })`, the `h-list surface` pattern). It only opens things: the
// panes keep whatever tabs they had. Top to bottom: header (day, previous / next, Today), the scheduler line,
// the day view of the day, At risk / Unscheduled / Repeating, and "View all" pinned to the bottom, which opens
// or focuses the full Calendar tab (a regular tab, see calendar.mjs).

const DAYSTART = 8 * 60, DAYEND = 19 * 60;
const LONGDAY = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };

// The scheduler line, compact: status plus the C17 wording when a run moved blocks (Review / Undo), or the
// deadline warning when Todos will miss (cal-risk).
//   mode "moved": "Scheduler moved N blocks · Review / Undo";  mode "warn": a warning line and Review
export function schedLine(p, { mode = "moved", n, reviewOpen = false, line, sub } = {}) {
  const { ic, btn, C } = p;
  const S = C.scheduler;
  const cnt = n ?? S.proposal.changes;
  if (mode === "warn") {
    return `<section class="h-cs-sched h-cs-sched--warn" aria-label="Scheduler">
<span class="h-cs-sched__ic">${ic("wand", 16)}</span>
<div class="h-cs-sched__b"><p class="h-cs-sched__t"><strong>${esc(line)}</strong></p>
<div class="h-cs-sched__r"><p class="h-cs-sched__s">${esc(sub)}</p><div class="h-cs-sched__a">${btn("Review", { v: "secondary", attrs: `aria-expanded="${reviewOpen}"`, cls: reviewOpen ? "is-open" : "" })}</div></div></div></section>`;
  }
  return `<section class="h-cs-sched" aria-label="Scheduler">
<span class="h-cs-sched__ic">${ic("wand", 16)}</span>
<div class="h-cs-sched__b"><p class="h-cs-sched__t"><strong>Scheduler moved ${cnt} blocks</strong></p>
<div class="h-cs-sched__r"><p class="h-cs-sched__s">${esc(S.state)}</p><div class="h-cs-sched__a">${btn("Review", { v: "secondary", attrs: `aria-expanded="${reviewOpen}"`, cls: reviewOpen ? "is-open" : "" })}${btn("Undo", { v: "tertiary" })}</div></div></div></section>`;
}

// The three lists, same items and wording as the bottom trays they replace. mobile: 44px targets.
export function calSections(p, { mobile = false } = {}) {
  const { ic, btn, C } = p;
  const cls = mobile ? "is-m" : "";
  const risk = `<section class="h-cal-tsec ${cls}" aria-label="At risk"><h2 class="h-cal-sec__h">${ic("warn", 14)}<span>At risk</span><span class="h-count">${C.atRisk.length}</span></h2>
${C.atRisk.map(r => `<a class="h-cal-li h-cal-li--risk" href="#"><span class="h-cal-li__t"><span class="h-cal-id">${r.todo}</span> ${esc(r.title)}</span><span class="h-cal-li__s">${r.state === "miss" ? `<span class="h-cal-risk h-cal-risk--miss">${ic("warn", 12)}Will miss</span> · ` : ""}${esc(r.why)}</span></a>`).join("")}</section>`;
  const uns = `<section class="h-cal-tsec ${cls}" aria-label="Unscheduled"><h2 class="h-cal-sec__h">${ic("inbox", 14)}<span>Unscheduled</span><span class="h-count">${C.unscheduled.length}</span><span class="h-cal-sec__hint">Drag onto a day</span></h2>
${C.unscheduled.map(u => `<div class="h-cal-li h-cal-li--drag" draggable="true"><button class="h-cal-li__grip" type="button" aria-label="Drag ${u.todo} onto the calendar">${ic("grip", 14)}</button><span class="h-cal-li__b"><span class="h-cal-li__t"><span class="h-cal-id">${u.todo}</span> ${esc(u.title)}</span><span class="h-cal-li__s">${u.estimate ? `<span class="h-num">${u.estimate}</span> · ` : ""}${esc(u.why)}</span></span>${u.estimate ? "" : btn("Add estimate", { v: "ghost", cls: "h-cal-li__btn" })}</div>`).join("")}</section>`;
  const rep = `<section class="h-cal-tsec ${cls}" aria-label="Repeating"><h2 class="h-cal-sec__h">${ic("repeat", 14)}<span>Repeating</span><span class="h-count">${C.repeating.length}</span></h2>
${C.repeating.map(r => `<div class="h-cal-li"><span class="h-cal-li__t">${esc(r.title)}<span class="h-cal-kind ${r.kind === "must-do" ? "is-must" : ""}">${r.kind === "must-do" ? "Must-do" : "Skippable"}</span></span><span class="h-cal-li__s h-num">${esc(r.rule)} · ${esc(r.note)}</span></div>`).join("")}</section>`;
  return { risk, uns, rep };
}

// The deadline row and the early row above the time column.
function dayHead(p, day) {
  const { ic, C } = p;
  const next = C.days.find(d => d.deadlines.length && C.days.indexOf(d) > C.days.indexOf(day));
  const dl = day.deadlines.length
    ? day.deadlines.map(x => `<a class="h-cal-dlc ${x.hard || x.state === "miss" ? "is-hard" : ""}" href="#" title="Deadline: ${esc(x.todo + " " + x.title)}">
<span class="h-cal-dlc__h">${ic("flag", 12)}<span>Deadline</span>${x.state === "miss" ? `<span class="h-cal-hard h-cal-hard--miss">Will miss</span>` : x.hard ? `<span class="h-cal-hard">Hard</span>` : ""}</span>
<span class="h-cal-dlc__t">${x.time ? `<span class="h-num">${x.time}</span> · ` : ""}<span class="h-cal-id">${x.todo}</span> ${esc(x.title)}</span></a>`).join("")
    : `<p class="h-cs-nodl">${ic("flag", 12)}<span><strong>No deadlines ${day.today ? "today" : "this day"}</strong>${next ? `<span>Next: ${next.label} · <span class="h-cal-id">${next.deadlines[0].todo}</span> ${esc(next.deadlines[0].title)}</span>` : ""}</span></p>`;
  const early = day.items.find(i => i.outside);
  const ec = early ? `<button class="h-cal-ec ${early.done ? "is-done" : ""} ${early.skipped ? "is-skipped" : ""}" type="button" aria-label="${esc(early.title)} ${early.start}, early, repeating, ${early.repeat}${early.done ? ", done" : ""}${early.skipped ? ", skipped" : ""}">${early.skipped ? ic("skipped", 12) : early.done ? ic("check", 12) : ic("repeat", 12)}<span class="h-cal-ec__t">${esc(early.title)}</span><span class="h-num">${early.start}</span><span class="h-cal-ec__k">${early.skipped ? "Skipped" : early.done ? "Done" : "Early"}</span></button>` : "";
  return `<div class="h-cs-dh"><div class="h-cs-dl">${dl}</div>${ec ? `<div class="h-cs-er">${ec}</div>` : ""}</div>`;
}

// The time column over work hours, now line, blocks. Opens scrolled to now (see the inline script).
function timeline(p, day, o) {
  const { ic, C } = p;
  const HH = o.hh || 40;
  const Y = m => `${(((m - DAYSTART) / 60) * HH).toFixed(1)}px`;
  const nowM = toMin(C.now);
  const block = it => {
    const s = toMin(it.start), e = toMin(it.end), m = e - s;
    const risk = p.riskIds.has(it.todo) && !it.done;
    const size = m >= 55 ? "l" : "s";
    const hover = o.hover && o.hover(day, it), sel = o.sel && o.sel(day, it);
    const stateOn = risk || !!it.state || !!it.skipped;
    const title = `<span class="h-cal-b__t">${p.kindIcon(it)}<span class="h-cal-b__tt">${esc(it.title)}</span>${it.stack ? `<span class="h-cal-x h-num" aria-hidden="true">×${it.stack}</span>` : ""}</span>`;
    const bits = [];
    if (it.todo && it.kind !== "repeat") bits.push(`<span class="h-cal-id">${it.todo}</span>`);
    if (it.kind === "busy") bits.push(it.source === "Google" ? "Google" : "Busy block");
    if (it.chunk && !it.noChunks) bits.push(it.chunk);
    if (it.noChunks) bits.push("No chunks");
    if (it.kind === "fixed") bits.push("Pinned");
    if (it.suggested) bits.push(`Suggested ${it.estimate}`);
    if (it.kind === "repeat" && it.repeat === "must-do") bits.push("Must-do");
    if (it.done) bits.push("Done");
    const tag = p.stateTag(it, risk, size === "s");
    const body = size === "s"
      ? `<span class="h-cal-b__row">${title}${stateOn ? tag : it.suggested ? `<span class="h-cal-b__m h-cal-b__m--in">${esc(it.estimate)}</span>` : ""}</span>`
      : `${title}<span class="h-cal-b__m">${tag}${bits.join(" · ")}</span>`;
    const label = `${it.title}, ${it.start} to ${it.end}, ${p.kindWord(it)}${it.chunk ? ", chunk " + it.chunk : ""}${it.done ? ", done" : ""}${it.state === "miss" ? ", will miss its deadline" : risk ? ", at risk" : ""}${it.state === "moved" ? ", moved by the scheduler" : ""}${it.state === "new" ? ", added by the scheduler" : ""}${it.skipped ? ", skipped" : ""}. ${it.todo ? "Opens the Todo as a tab" : "Busy time"}`;
    const stack = it.stack ? `<span class="h-cal-stack" aria-hidden="true" style="top:calc(${Y(s)} + 4px);height:${(m / 60 * HH).toFixed(1)}px"></span>` : "";
    return `${stack}<button class="${p.blockCls(day, it).replace("is-sel", "")} h-cs-b h-cal-b--${size} ${hover ? "is-hover" : ""} ${sel ? "is-picked" : ""}" type="button" style="top:${Y(s)};height:max(${(m / 60 * HH).toFixed(1)}px, 22px)" aria-label="${esc(label)}">${body}</button>`;
  };
  const marker = it => {
    const s = toMin(it.start);
    if (it.kind === "dispatch") return `<div class="h-cal-mk h-cal-mk--dispatch" style="top:${Y(s)}"><a class="h-cal-mk__tag" href="#" aria-label="Dispatch ${it.todo} at ${it.start}: ${esc(it.note)}">${ic("play", 12)}<span class="h-cal-mk__t"><strong>Dispatch ${it.start}</strong><span><span class="h-cal-id">${it.todo}</span> · ${esc(it.note)}</span></span></a></div>`;
    return `<div class="h-cal-mk h-cal-mk--due" style="top:${Y(s)}"><a class="h-cal-mk__tag" href="#">${ic("flag", 12)}<span class="h-cal-mk__t"><strong>${it.todo} due ${it.start}</strong><span>Hard deadline</span></span></a></div>`;
  };
  const items = day.off
    ? `<div class="h-cal-offlabel">${ic("moon", 16)}<span>${esc(day.offLabel)}</span></div>`
    : day.items.filter(i => !i.outside).map(it => (it.kind === "dispatch" || it.kind === "deadline-marker") ? marker(it) : block(it)).join("");
  const hours = []; for (let h = 8; h <= 19; h++) hours.push(h);
  const gut = hours.filter(h => !day.today || Math.abs(h * 60 - nowM) >= 20).map(h => `<span class="h-cal-hr h-num" style="top:${Y(h * 60)}">${String(h).padStart(2, "0")}:00</span>`).join("")
    + (day.today ? `<span class="h-cal-nowlbl h-num" style="top:${Y(nowM)}">${C.now}</span>` : "");
  const lines = hours.map(h => `<i style="top:${Y(h * 60)}"></i>`).join("");
  const now = day.today ? `<div class="h-cs-now" style="top:${Y(nowM)}" role="img" aria-label="Now, ${C.now}"><i></i></div>` : "";
  // opens scrolled to now: about a quarter of the way down the visible window
  const startAt = day.today ? Math.max(0, Math.round((nowM - DAYSTART) / 60 * HH - 70)) : Math.max(0, Math.round(((o.focusAt ? toMin(o.focusAt) : DAYSTART) - DAYSTART) / 60 * HH - 12));
  return `<div class="h-cs-scroll" tabindex="0" role="region" aria-label="${esc(day.label)} schedule, scrolls">
<div class="h-cs-tl ${day.off ? "is-off" : ""} ${day.today ? "is-today" : ""}" style="--hh:${HH}px"><div class="h-cs-gut" aria-hidden="true">${gut}</div><div class="h-cs-lines" aria-hidden="true">${lines}</div><div class="h-cs-items">${o.extra ? o.extra(day) : ""}${items}${now}</div></div>
<script>document.currentScript.parentElement.scrollTop=${startAt}</script></div>`;
}

// calSidebar(ctx, p, o): o = { dayIndex, sched: html, hover(d,it), sel(d,it), focusAt }
export function calSidebar(ctx, p, o = {}) {
  const { k, ic, btn, C } = p;
  const day = C.days[o.dayIndex || 0];
  const [wk, dn] = day.label.split(" ");
  const title = day.today ? "Today" : LONGDAY[wk];
  const sub = `${wk} ${dn} Dec${day.off ? " · Day off" : day.weekend ? " · Weekend" : ""}`;
  const top = `<header class="h-cs-top"><div class="h-cs-top__t"><h2 class="h-cs-top__h">${title}</h2><p class="h-cs-top__d h-num">${sub}</p></div>
<div class="h-cs-nav" role="group" aria-label="Day">${day.today ? "" : btn("Today", { v: "tertiary", cls: "h-cs-today" })}${btn("Previous day", { v: "ghost", only: true, icon: li("chevL", 16) })}${btn("Next day", { v: "ghost", only: true, icon: li("chevR", 16) })}</div></header>`;
  const sched = typeof o.sched === "function" ? o.sched(p) : (o.sched ?? schedLine(p, {}));
  const secs = calSections(p);
  const dayView = `<section class="h-cs-day" aria-label="${title}, ${wk} ${dn} Dec">${dayHead(p, day)}${timeline(p, day, o)}</section>`;
  return `<aside class="h-list surface h-cs" aria-label="Calendar">${top}${sched}<div class="h-list__scroll h-cs-main">${dayView}<div class="h-cs-secs">${secs.risk}${secs.uns}${secs.rep}</div></div>
<footer class="h-cs-foot"><a class="button button--secondary h-cs-all" href="${ctx.href("calendar")}" aria-label="View all: open the full Calendar tab">${ic("calendar", 16)}<span>View all</span>${ic("chevron", 14)}</a></footer></aside>`;
}

export const css = px(String.raw`
/* ============ Calendar section sidebar (desktop) ============ */
.h-cs{min-width:0}
.h-cs-top{display:flex;align-items:center;gap:var(--s2);padding:var(--s3) var(--s2) var(--s2) var(--s4)}
.h-cs-top__t{flex:1;min-width:0}
.h-cs-top__h{font-size:var(--fs-md);font-weight:600;line-height:1.5rem}
.h-cs-top__d{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-cs-nav{display:flex;align-items:center;gap:2px;flex:none}
.h-cs-nav .button--icon-only{width:32px;min-width:32px;color:var(--ink-2)}
.h-cs-today.button{margin-right:2px}
.h-cs-sched{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:var(--s2);margin:0 var(--s2) var(--s2);padding:var(--s2);border-radius:var(--r-lg);background:var(--accent-soft);color:var(--foreground)}
.h-cs-sched__ic{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:var(--r-md);background:var(--surface);color:var(--accent-soft-foreground);flex:none}
.h-cs-sched__b{min-width:0}
.h-cs-sched__t{font-size:.8125rem;line-height:1.75rem;white-space:nowrap}
.h-cs-sched__t strong{font-weight:600}
.h-cs-sched__r{display:flex;align-items:center;justify-content:space-between;gap:var(--s2);margin-top:-2px}
.h-cs-sched__s{font-size:var(--fs-xs);line-height:1rem;color:color-mix(in oklab,var(--accent-soft-foreground) 70%,var(--foreground));min-width:0}
.h-cs-sched__a{display:flex;gap:2px;flex:none}
.h-cs-sched__a .button{height:28px;min-height:28px;padding:0 10px}
.h-cs-sched__a .button--secondary{--button-bg:var(--surface);background:var(--surface)}
.h-cs-sched__a .button--tertiary{background:none}
.h-cs-sched__a .button.is-open{background:var(--foreground);color:var(--background)}
.h-cs-sched--warn{background:var(--danger-soft)}
.h-cs-sched--warn .h-cs-sched__ic{color:var(--danger-soft-foreground)}
.h-cs-sched--warn .h-cs-sched__s{color:var(--foreground)}
.h-cs-sched--warn .h-cs-sched__r{align-items:flex-start}

/* the day view: deadline row, early row, then the time column, which scrolls on its own */
.h-cs-main{display:flex;flex-direction:column;gap:6px;padding-top:0}
.h-cs-day{display:flex;flex-direction:column;flex:none;height:312px;min-width:0;border-radius:var(--r-lg);background:var(--surface-secondary);overflow:hidden}
.h-cs-dh{flex:none;display:flex;flex-direction:column;gap:3px;padding:4px;border-bottom:1px solid var(--separator);background:var(--surface-secondary)}
.h-cs-dl{display:flex;flex-direction:column;gap:2px;min-width:0}
.h-cs-nodl{display:flex;align-items:flex-start;gap:6px;padding:3px var(--s2);font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-cs-nodl>.ic{margin-top:2px}
.h-cs-nodl>span{display:flex;flex-direction:column;min-width:0}
.h-cs-nodl strong{color:var(--foreground);font-weight:600}
.h-cs-nodl>span>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-cs-er .h-cal-ec{height:24px}
.h-cs-scroll{flex:1;min-height:0;overflow:auto;position:relative;scrollbar-width:thin}
.h-cs-scroll:focus-visible{outline:2px solid var(--focus);outline-offset:-2px}
.h-cs-tl{position:relative;display:grid;grid-template-columns:44px minmax(0,1fr);height:calc(var(--hh) * 11 + 16px);padding-top:8px}
.h-cs-gut{position:relative}
.h-cs-lines{position:absolute;left:44px;right:0;top:8px;bottom:0;pointer-events:none}
.h-cs-lines i{position:absolute;left:0;right:0;border-top:1px solid var(--separator)}
.h-cs-items{position:relative;min-width:0}
.h-cs-tl.is-off .h-cs-items{background:repeating-linear-gradient(135deg,transparent 0 7px,color-mix(in oklab,var(--foreground) 6%,transparent) 7px 8px)}
.h-cs-now{position:absolute;left:-1px;right:0;z-index:3;height:0;border-top:2px solid var(--danger);pointer-events:none}
.h-cs-now i{position:absolute;left:-5px;top:-6px;width:10px;height:10px;border-radius:50%;background:var(--danger)}
.h-cs-b{left:3px;right:6px;transition:none}
.h-cs-b.h-cal-b--l{padding:2px var(--s2);justify-content:center}
.h-cs-b.is-hover,.h-cs-b:hover{box-shadow:0 2px 8px rgb(0 0 0 / .12);border-color:var(--accent)}
.h-cs-b.is-picked{border:2px solid var(--accent);padding:1px calc(var(--s2) - 1px)}
.h-cs-b:focus-visible{outline:2px solid var(--focus);outline-offset:1px;z-index:5}
.h-cs-items .h-cal-stack{left:7px;right:2px}
.h-cs-items .h-cal-mk__tag{left:3px;right:6px}
.h-cs-items .h-cal-offlabel{top:calc(var(--hh) * 1.2)}

/* At risk, Unscheduled, Repeating */
.h-cs-secs{display:flex;flex-direction:column;gap:6px}
.h-cs-secs .h-cal-tsec{flex:none}
.h-cs-secs .h-cal-li{padding:4px var(--s2)}
.h-cs-secs .h-cal-li--drag{padding-left:2px}
.h-cs-secs .h-cal-li__s{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-cs-secs .h-cal-li--risk .h-cal-li__s{white-space:normal}
.h-cs-secs .h-cal-sec__hint{font-size:11px}
.h-cs-foot{flex:none;padding:var(--s2);border-top:1px solid var(--separator)}
.h-cs-all.button{display:flex;align-items:center;justify-content:center;gap:var(--s2);width:100%;height:40px;font-weight:600}
.h-cs-all.button>.ic:last-child{margin-left:auto;color:var(--ink-2)}
.h-cs-all.button{justify-content:flex-start;padding:0 var(--s3)}
.h-cs-all.button>span{flex:1;text-align:center}
.h-cs-sched__a .button:focus-visible,.h-cs-all:focus-visible,.h-cs-nav .button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
`);
