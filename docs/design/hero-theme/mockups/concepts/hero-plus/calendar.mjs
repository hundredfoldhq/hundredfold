import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";
import { calSidebar, calSections } from "./calside.mjs";

// Hero · Advanced: the calendar (spec 013). The scheduler is a visible collaborator: a status + proposal bar,
// per-day capacity in every day header, at-risk warnings on the blocks themselves, drag affordances.

// local icons, same 24px / 1.7 stroke grammar as the kit
const LI = {
  busy: '<circle cx="12" cy="12" r="8.5"/><path d="m6.2 6.2 11.6 11.6"/>',
  resize: '<path d="M8 10h8M8 14h8"/>',
  chevL: '<path d="m15 6-6 6 6 6"/>',
  chevR: '<path d="m9 6 6 6-6 6"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  minus: '<path d="M6 12h12"/>',
};
const li = (n, size = 16, cls = "") => `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LI[n]}</svg>`;

const toMin = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const dur = m => m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? " " + (m % 60) + "m" : ""}` : `${m}m`;
const DAYSTART = 8 * 60, DAYEND = 19 * 60;

// planned (Todo work: work, fixed, repeat-with-Todo) vs busy, inside working hours
function capacity(day) {
  let planned = 0, busy = 0;
  for (const it of day.items) {
    if (it.outside || it.kind === "dispatch" || it.kind === "deadline-marker") continue;
    const m = Math.min(toMin(it.end), DAYEND) - Math.max(toMin(it.start), DAYSTART);
    if (m <= 0) continue;
    if (it.kind === "busy") busy += m; else planned += m;
  }
  const total = DAYEND - DAYSTART;
  return { planned, busy, free: total - planned - busy, total };
}

function parts(ctx, o = {}) {
  const k = kit(ctx);
  const { data } = ctx;
  const C = o.C || data.calendar;
  const { ic, btn, chip } = k;
  const todoById = Object.fromEntries(data.todos.map(t => [t.id, t]));
  const riskIds = new Set(o.noRisk ? [] : C.atRisk.map(r => r.todo));
  const sel = C.selected;
  const isSel = o.isSel || ((d, it) => d.key === "fri13" && it.todo === sel.todo && it.start === "15:30");

  const kindIcon = it => {
    if (it.kind === "busy") return it.source === "Google" ? ic("google", 14) : li("busy", 14);
    if (it.kind === "fixed") return ic("pin", 14);
    if (it.kind === "repeat") return ic("repeat", 14);
    if (it.done) return ic("check", 14);
    return ic("sparkle", 14);
  };
  const kindWord = it => it.kind === "busy" ? (it.source === "Google" ? "Google Calendar" : "Busy block")
    : it.kind === "fixed" ? "Fixed time, pinned" : it.kind === "repeat" ? `Repeating, ${it.repeat}` : it.suggested ? "Auto-scheduled, suggested estimate" : "Auto-scheduled";
  const blockCls = (d, it) => ["h-cal-b", `h-cal-b--${it.kind}`, it.done ? "is-done" : "", it.suggested ? "is-sug" : "", riskIds.has(it.todo) && !it.done && it.state !== "miss" ? "is-risk" : "", it.state === "miss" ? "is-miss" : "", it.state === "moved" ? "is-moved" : "", it.state === "new" ? "is-new" : "", it.skipped ? "is-skipped" : "", it.stack ? "is-stack" : "", isSel(d, it) ? "is-sel" : ""].join(" ");
  const meta = it => {
    const bits = [];
    if (it.todo && it.kind !== "repeat") bits.push(`<span class="h-cal-id">${it.todo}</span>`);
    if (it.kind === "busy") bits.push(it.source === "Google" ? "Google" : "Busy block");
    if (it.chunk && !it.noChunks) bits.push(`${it.chunk}`);
    if (it.noChunks) bits.push("No chunks");
    if (it.kind === "fixed") bits.push("Pinned");
    if (it.suggested) bits.push(`Suggested ${it.estimate}`);
    if (it.kind === "repeat" && it.repeat === "must-do") bits.push("Must-do · 1 overdue");
    if (it.done) bits.push("Done");
    return bits.join(" · ");
  };
  const stateTag = (it, risk, compact = false) => {
    const flag = (cls, icon, word, title) => compact
      ? `<span class="h-cal-flag ${cls}" role="img" aria-label="${word}" title="${title}">${ic(icon, 12)}</span>`
      : `<span class="h-cal-flag ${cls}">${ic(icon, 12)}${word}</span>`;
    if (it.state === "miss") return `<span class="h-cal-risk h-cal-risk--miss">${ic("warn", 12)}Will miss</span>`;
    if (it.state === "moved") return flag("", "arrowRight", "Moved", "Moved by the scheduler");
    if (it.state === "new") return flag("h-cal-flag--new", "plus", "New", "Added by the scheduler");
    if (it.skipped) return flag("h-cal-flag--skip", "skipped", "Skipped", "Skipped");
    return risk ? `<span class="h-cal-risk">${ic("warn", 12)}At risk</span>` : "";
  };
  return { k, C, ic, btn, chip, todoById, riskIds, sel, isSel, kindIcon, kindWord, blockCls, meta, stateTag };
}

// ================================================================ desktop
export const calIcon = li;
export const calParts = parts;
export const calCapacity = capacity;
export const calDur = dur;
export const calToMin = toMin;

// The scheduler status bar. mode "moved": a run applied its change set, the user reviews or undoes it
// (plan call C17, FR-034, FR-057). mode "warn": deadline warnings are open (FR-032, FR-033).
export function schedBar(p, { mode = "moved", reviewOpen = false, n, line, sub, warnN } = {}) {
  const { ic, btn, chip, C } = p;
  const S = C.scheduler;
  const status = `<span class="h-cal-sched__ic">${ic("wand", 18)}</span>
<div class="h-cal-sched__st"><p class="h-cal-sched__t"><strong>Scheduler</strong>${chip(S.state, { tone: "success", icon: ic("check", 12) })}</p><p class="h-cal-sched__s h-num">Last run ${S.lastRun} · next ${S.nextRun}</p></div>
${btn("Run scheduler now", { v: "tertiary", only: true, icon: ic("refresh", 16), cls: "h-cal-run" })}
<span class="h-cal-sched__sep" aria-hidden="true"></span>`;
  if (mode === "warn") {
    return `<section class="h-cal-sched h-cal-sched--warn" aria-label="Scheduler">${status}
<div class="h-cal-prop"><p class="h-cal-prop__t"><span class="h-cal-prop__n h-cal-prop__n--warn h-num">${warnN}</span><strong>${esc(line)}</strong></p><p class="h-cal-prop__s">${esc(sub)}</p></div>
<div class="h-cal-prop__a">${btn("Review", { v: "secondary", attrs: `aria-expanded="${reviewOpen}"`, cls: reviewOpen ? "is-open" : "" })}</div></section>`;
  }
  const cnt = n ?? S.proposal.changes;
  return `<section class="h-cal-sched" aria-label="Scheduler">${status}
<div class="h-cal-prop"><p class="h-cal-prop__t"><span class="h-cal-prop__n h-num">${cnt}</span><strong>Scheduler moved ${cnt} blocks</strong></p><p class="h-cal-prop__s">${esc(sub || S.proposal.summary)}</p></div>
<div class="h-cal-prop__a">${btn("Review", { v: "secondary", attrs: `aria-expanded="${reviewOpen}"`, cls: reviewOpen ? "is-open" : "" })}${btn("Undo", { v: "tertiary", icon: li("undo", 14) })}</div>
</section>`;
}

// o: { C, isSel, noRisk, bar, notice, card, tray, leftExtra, dayHead(d, html), col(d, html), after, shell, label1 }
export function calendarScreen(ctx, o = {}) {
  const p = parts(ctx, o);
  const { k, C, ic, btn, chip, sel } = p;
  const { data } = ctx;
  const S = C.scheduler;
  // At the tab's width (about 720px beside the sidebar) seven columns leave about 105px for a weekday, too narrow
  // for block titles, so the tab opens on Week: the working days only (non-working days hidden), about 125px each.
  // 7 days is one click away and keeps the weekend as two 40px strips.
  const view = o.view || "Week";
  const days = view === "7 days" ? C.days : C.days.filter(d => !d.weekend);
  const cols = days.map(d => d.weekend ? "40px" : "minmax(0,1fr)").join(" ");

  // ---- header: the standard in-tab page header (large title, sub, actions), as on Cron and Limits ----
  const views = k.tabs(C.views.map(v => ({ label: v, selected: v === view })), { label: "Calendar view", cls: "h-cal-views" });
  const nav = `<div class="h-cal-nav" role="group" aria-label="Date range">${btn("Previous week", { v: "ghost", only: true, icon: li("chevL", 16) })}${btn("Next week", { v: "ghost", only: true, icon: li("chevR", 16) })}${btn("Today", { v: "tertiary" })}</div>`;
  const sync = `<span class="h-cal-sync" title="${esc(C.sync.account)}">${ic("google", 16)}<span><strong>${esc(C.sync.provider)}</strong> · ${esc(C.sync.state)}</span>${ic("check", 14, 'class="ic h-cal-sync__ok"')}</span>`;
  const header = k.largeTitle("Calendar", { sub: `<span class="h-num">${esc(C.range)}</span>`, actions: `${nav}${views}${sync}` });

  // ---- scheduler bar: status + what the last run did ----
  const bar = o.bar ? o.bar(p) : schedBar(p, {});

  // ---- day heads, deadline strip, early row ----
  const defHead = d => {
    if (d.weekend) return `<div class="h-cal-dh h-cal-dh--we"><p class="h-cal-dh__d">${d.label.split(" ")[0]}</p><p class="h-cal-dh__n h-num">${d.label.split(" ")[1]}</p><p class="h-cal-dh__off">Off</p></div>`;
    const cap = capacity(d);
    const capHtml = d.off
      ? `<p class="h-cal-cap__off">${ic("moon", 12)}<span>Day off</span></p>`
      : `<div class="h-cal-cap" role="img" aria-label="${dur(cap.planned)} planned, ${dur(cap.busy)} busy, ${dur(cap.free)} free of 11h">
<div class="h-cal-cap__bar" aria-hidden="true"><i class="h-cal-cap__p" style="width:${(cap.planned / cap.total * 100).toFixed(1)}%"></i><i class="h-cal-cap__b" style="width:${(cap.busy / cap.total * 100).toFixed(1)}%"></i></div>
<p class="h-cal-cap__t h-num" aria-hidden="true"><span>${dur(cap.planned)}</span><span>${dur(cap.free)} free</span></p></div>`;
    return `<div class="h-cal-dh ${d.today ? "is-today" : ""} ${d.off ? "is-off" : ""}"><p class="h-cal-dh__r"><span class="h-cal-dh__d">${d.label.split(" ")[0]}</span><span class="h-cal-dh__n h-num">${d.label.split(" ")[1]}</span>${d.today ? `<span class="h-cal-today">Today</span>` : ""}</p>${capHtml}</div>`;
  };
  const head = d => o.dayHead ? o.dayHead(d, defHead(d), p) : defHead(d);
  const dl = d => {
    if (d.weekend) return `<div class="h-cal-dl h-cal-dl--we"></div>`;
    return `<div class="h-cal-dl">${d.deadlines.map(x => `<a class="h-cal-dlc ${x.hard || x.state === "miss" ? "is-hard" : ""}" href="${x.todo === "PLT-214" ? ctx.href("todo") : "#"}" title="Deadline: ${esc(x.todo + " " + x.title)}${x.hard ? " (hard)" : ""}${x.state === "miss" ? " (will miss)" : ""}">
<span class="h-cal-dlc__h">${ic("flag", 12)}<span>Deadline</span>${x.state === "miss" ? `<span class="h-cal-hard h-cal-hard--miss">Will miss</span>` : x.hard ? `<span class="h-cal-hard">Hard</span>` : ""}</span>
<span class="h-cal-dlc__t">${x.time ? `<span class="h-num">${x.time}</span> · ` : ""}<span class="h-cal-id">${x.todo}</span> ${esc(x.title)}</span></a>`).join("")}</div>`;
  };
  const early = d => {
    if (d.weekend) return `<div class="h-cal-er h-cal-er--we"></div>`;
    const it = d.items.find(i => i.outside);
    if (!it) return `<div class="h-cal-er"></div>`;
    return `<div class="h-cal-er"><button class="h-cal-ec ${it.done ? "is-done" : ""} ${it.skipped ? "is-skipped" : ""}" type="button" aria-label="${esc(it.title)} ${it.start}, repeating, ${it.repeat}${it.done ? ", done" : ""}${it.skipped ? ", skipped" : ""}">${it.skipped ? ic("skipped", 12) : it.done ? ic("check", 12) : ic("repeat", 12)}<span class="h-cal-ec__t">${esc(it.title)}</span><span class="h-num">${it.start}</span><span class="h-cal-ec__k">${it.skipped ? "Skipped" : it.done ? "Done" : "Skippable"}</span></button></div>`;
  };

  // ---- body ----
  const H = (m) => `calc(var(--hh) * ${((m - DAYSTART) / 60).toFixed(4)})`;
  const block = (d, it) => {
    const s = toMin(it.start), e = toMin(it.end), m = e - s;
    const size = m >= 90 ? "xl" : m >= 58 ? "l" : "s";
    const selNow = p.isSel(d, it);
    const risk = p.riskIds.has(it.todo) && !it.done;
    const stateOn = risk || !!it.state || !!it.skipped;
    const grip = selNow ? `<span class="h-cal-grip" title="Drag to move" aria-hidden="true">${ic("grip", 14)}</span>` : "";
    const title = `<span class="h-cal-b__t">${p.kindIcon(it)}<span class="h-cal-b__tt">${esc(it.title)}</span>${it.stack ? `<span class="h-cal-x h-num" aria-hidden="true">×${it.stack}</span>` : ""}${grip}</span>`;
    const time = `<span class="h-num">${it.start}–${it.end}</span>`;
    const riskTag = p.stateTag(it, risk, size === "s");
    const bits = [];
    if (it.todo && it.kind !== "repeat") bits.push(`<span class="h-cal-id">${it.todo}</span>`);
    if (it.kind === "busy") bits.push(it.source === "Google" ? "Google" : "Busy block");
    if (it.chunk && !it.noChunks) bits.push(it.chunk);
    if (it.noChunks) bits.push("No chunks");
    if (it.progress) bits.push(`${size === "l" ? `<i class="h-cal-b__pgi" aria-hidden="true"><i style="width:33%"></i></i>` : ""}<span class="h-num">${it.progress}</span>`);
    if (it.kind === "fixed") bits.push("Pinned");
    if (it.suggested) bits.push(`Suggested ${it.estimate}`);
    if (it.kind === "repeat" && it.repeat === "must-do") bits.push("Must-do · 1 overdue");
    if (it.done) bits.push("Done");
    let body;
    if (size === "s") {
      const tail = stateOn ? riskTag : it.suggested ? `<span class="h-cal-b__m h-cal-b__m--in">${esc(it.estimate)}</span>` : "";
      body = `<span class="h-cal-b__row">${title}${tail}</span>`;
    } else if (size === "m") {
      body = `${title}<span class="h-cal-b__m">${riskTag}${bits.join(" · ")}</span>`;
    } else {
      body = `${title}<span class="h-cal-b__m">${riskTag}${bits.join(" · ")}</span>${size === "xl" ? `<span class="h-cal-b__m">${time}</span>` : ""}`;
    }
    const prog = it.progress && size !== "l" ? `<span class="h-cal-b__pgbar" aria-hidden="true"><i style="width:33%"></i></span>` : "";
    const resize = selNow ? `<span class="h-cal-resize" title="Drag to resize" aria-hidden="true">${li("resize", 14)}</span>` : "";
    const label = `${it.title}, ${it.start} to ${it.end}, ${p.kindWord(it)}${it.chunk ? ", chunk " + it.chunk : ""}${it.progress ? ", " + it.progress + " done" : ""}${it.stack ? ", " + it.stack + " occurrences stacked" : ""}${it.done ? ", done" : ""}${it.state === "miss" ? ", will miss its deadline" : risk ? ", at risk" : ""}${it.state === "moved" ? ", moved by the scheduler" : ""}${it.state === "new" ? ", added by the scheduler" : ""}${it.skipped ? ", skipped" : ""}`;
    const stack = it.stack ? `<span class="h-cal-stack" aria-hidden="true" style="top:calc(${H(s)} + 4px);height:calc(var(--hh) * ${(m / 60).toFixed(4)})"></span>` : "";
    return `${stack}<button class="${p.blockCls(d, it)} h-cal-b--${size}" type="button" style="top:${H(s)};height:max(calc(var(--hh) * ${(m / 60).toFixed(4)}), 22px)" aria-label="${esc(label)}" ${selNow ? 'aria-pressed="true"' : ""}>${body}${prog}${resize}</button>`;
  };
  const marker = (d, it) => {
    const s = toMin(it.start);
    if (it.kind === "dispatch") {
      const t = p.todoById[it.todo];
      return `<div class="h-cal-mk h-cal-mk--dispatch" style="top:${H(s)}"><a class="h-cal-mk__tag" href="#" aria-label="Dispatch ${it.todo} at ${it.start}: ${esc(it.note)}" title="${esc(it.title)}">${ic("play", 12)}<span class="h-cal-mk__t"><strong>Dispatch ${it.start}</strong><span><span class="h-cal-id">${it.todo}</span> · ${esc(it.note)}</span></span></a></div>`;
    }
    return `<div class="h-cal-mk h-cal-mk--due" style="top:${H(s)}"><a class="h-cal-mk__tag" href="#" title="${esc(it.todo)} deadline ${it.start}">${ic("flag", 12)}<span class="h-cal-mk__t"><strong>${it.todo} due ${it.start}</strong><span>Hard deadline</span></span></a></div>`;
  };
  const col = d => {
    if (d.weekend) return `<div class="h-cal-col h-cal-col--we" aria-label="${d.label}, weekend, not working"><span class="h-cal-we">Weekend · not working</span></div>`;
    const inner = d.off
      ? `<div class="h-cal-offlabel">${ic("moon", 16)}<span>${esc(d.offLabel)}</span></div>`
      : d.items.filter(i => !i.outside).map(it => (it.kind === "dispatch" || it.kind === "deadline-marker") ? marker(d, it) : block(d, it)).join("");
    const now = d.today ? `<div class="h-cal-now" style="top:${H(toMin(C.now))}" role="img" aria-label="Now, ${C.now}"><i></i></div>` : "";
    const extra = o.colExtra ? o.colExtra(d) : "";
    return `<div class="h-cal-col ${d.off ? "is-off" : ""} ${d.today ? "is-today" : ""}" role="group" aria-label="${d.label}">${extra}${inner}${now}</div>`;
  };
  const hours = [];
  for (let h = 8; h <= 19; h++) hours.push(h);
  const gutter = `<div class="h-cal-gut" aria-hidden="true">${hours.filter(h => Math.abs(h * 60 - toMin(C.now)) >= 20).map(h => `<span class="h-cal-hr h-num" style="top:${H(h * 60)}">${String(h).padStart(2, "0")}:00</span>`).join("")}<span class="h-cal-nowlbl h-num" style="top:${H(toMin(C.now))}">${C.now}</span></div>`;
  const lines = `<div class="h-cal-lines" aria-hidden="true">${hours.map(h => `<i style="top:${H(h * 60)}"></i>`).join("")}</div>`;

  // ---- the selected block's card, docked over Wed (day off) and Thu so Mon/Tue's at-risk flags, dispatch flag and suggestions stay visible ----
  const prop = (kk, v) => `<div class="h-cal-prop2"><dt>${kk}</dt><dd>${v}</dd></div>`;
  const selCard = `<section class="h-cal-sel h-cal-pop" role="dialog" aria-label="Selected block: ${esc(sel.title)}" >
<header class="h-cal-sel__h"><span class="h-cal-sel__ic">${ic("sparkle", 16)}</span><div class="h-cal-sel__tt"><p class="h-cal-sel__id"><span class="h-cal-id">${sel.todo}</span> · ${esc(sel.board)}</p><h3 class="h-cal-sel__t">${esc(sel.title)}</h3></div>${btn("Close", { v: "ghost", only: true, icon: ic("x", 16), cls: "h-tiny" })}</header>
<p class="h-cal-sel__pb">${ic("shield", 14)}<span><strong>${esc(C.personalBoard.name)} board</strong> · ${esc(C.personalBoard.note)}</span></p>
<p class="h-cal-sel__b">${ic("clock", 14)}<span class="h-num">${esc(sel.block)}</span></p>
<div class="h-cal-sel__pg">${k.meter("Progress", 33, { out: "1h of 3h" })}<p class="h-cal-sel__pgt">${esc(sel.progress)}</p></div>
<dl class="h-cal-props">${prop("Estimate", sel.estimate)}${prop("Min chunk", sel.minChunk)}${prop("Deadline", `Thu Dec 19 <span class="h-cal-hard">Hard</span>`)}${prop("Schedule", sel.schedule)}</dl>
<div class="h-cal-sel__sw">${k.sw(sel.auto, "Auto-scheduled", { visible: true })}<span class="h-cal-sel__swh">Places the 2h left</span></div>
<div class="h-cal-sel__a">${btn("Mark block done", { v: "secondary", icon: ic("check", 14) })}${btn("Pin here", { v: "secondary", icon: ic("pin", 14) })}${btn("Open Todo", { v: "tertiary", icon: ic("open", 14) })}</div>
</section>`;
  const grid = `<div class="h-cal-grid" style="--cols:52px ${cols}">
<div class="h-cal-sticky">
<div class="h-cal-row h-cal-row--dh"><div class="h-cal-corner"></div>${days.map(head).join("")}</div>
<div class="h-cal-row h-cal-row--dl"><div class="h-cal-lab">Due</div>${days.map(dl).join("")}</div>
<div class="h-cal-row h-cal-row--er"><div class="h-cal-lab">Early</div>${days.map(early).join("")}</div>
</div>
<div class="h-cal-body">${lines}${gutter}${days.map(col).join("")}${o.card !== undefined ? o.card : selCard}</div>
</div>`;

  // The tab is only the calendar: At risk, Unscheduled and Repeating live in the Calendar sidebar (calside.mjs).
  const body1 = `<div class="h-page h-intab h-cal-tab">${header}<div class="h-cal-left">${bar}${o.notice || ""}${grid}${o.leftExtra || ""}</div></div>`;
  return shell(ctx, { rail: "calendar", sidebar: calSidebar(ctx, p, o.side), cal: true, a1: "calendar", focus: 1, body1, label1: "Calendar", cls1: "h-pane--cal", ...(o.shell || {}) });
}

// ================================================================ phone: the daily home (no sidebar on the phone)
// Day view of Fri 13, then At risk / Unscheduled / Repeating (the sidebar's lists), then View all (the week view).
const LONGDAY = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
// o: { C, dayIndex, isSel, noRisk, top(p, cur), overlay, tabBar }
export function mCalendarScreen(ctx, o = {}) {
  const p = parts(ctx, o);
  const { k, C, ic, btn } = p;
  const today = C.days[o.dayIndex || 0];
  const cap = capacity(today);
  const nextDl = C.days.find(d => d.deadlines.length);
  const sw = C.days.map(d => {
    const [w, n] = d.label.split(" ");
    const busy = d.items.some(i => i.kind === "busy");
    const isCur = d === today;
    const mark = d.off ? `<span class="h-mcal-off">Off</span>` : busy ? `<span class="h-mcal-dot" aria-hidden="true"></span>` : `<span class="h-mcal-nodot" aria-hidden="true"></span>`;
    const lab = `${d.label}${d.today ? ", today" : ""}${d.off ? ", day off" : d.weekend ? ", weekend" : busy ? ", has busy time" : ""}`;
    return `<button class="h-mcal-day ${isCur ? "is-on" : ""} ${d.weekend ? "is-we" : ""} ${d.off ? "is-off" : ""}" type="button" role="tab" aria-selected="${isCur}" aria-label="${lab}"><span class="h-mcal-day__w">${w}</span><span class="h-mcal-day__n h-num">${n}</span>${mark}</button>`;
  }).join("");

  // compressed timeline: rows sized by duration (min 44px), free gaps shown, the now line placed in time
  const items = today.items;
  const rows = [];
  const pxPer = 1.2;
  const h = m => Math.max(44, Math.round(m * pxPer));
  let cursor = null;
  for (const it of items) {
    const s = toMin(it.start), e = toMin(it.end);
    if (cursor != null && s - cursor >= 30) rows.push({ gap: s - cursor, at: cursor });
    rows.push({ it, s, e });
    cursor = Math.max(cursor ?? 0, e);
  }
  const nowM = toMin(C.now);
  const row = r => {
    if (r.gap) return `<li class="h-mcal-gap"><span class="h-mcal-t h-num">${String(Math.floor(r.at / 60)).padStart(2, "0")}:${String(r.at % 60).padStart(2, "0")}</span><span class="h-mcal-gap__l">Free · ${dur(r.gap)}</span></li>`;
    const it = r.it, m = r.e - r.s;
    const risk = p.riskIds.has(it.todo) && !it.done;
    const mt = p.meta(it);
    const stateOn = risk || !!it.state || !!it.skipped;
    const isNow = !!today.today && nowM >= r.s && nowM < r.e;
    const nowIn = isNow ? `<span class="h-mcal-now" style="top:${Math.round((nowM - r.s) * pxPer)}px" role="img" aria-label="Now, ${C.now}"><i></i><span class="h-num">${C.now}</span></span>` : "";
    const label = `${it.title}, ${it.start} to ${it.end}, ${p.kindWord(it)}${it.chunk ? ", chunk " + it.chunk : ""}${it.done ? ", done" : ""}`;
    const picked = o.scrollSel && p.isSel(today, it);
    return `<li ${picked ? 'id="h-mcal-picked" ' : ""}class="h-mcal-r ${it.outside ? "is-early" : ""}" style="height:${h(m)}px"><span class="h-mcal-t h-num">${isNow ? "" : it.start}${it.outside ? `<span class="h-mcal-t__e">Early</span>` : ""}</span>
${it.stack ? `<span class="h-cal-stack h-mcal-stack" aria-hidden="true"></span>` : ""}<a class="${p.blockCls(today, it)} h-mcal-b" href="#" aria-label="${esc(label)}"><span class="h-cal-b__t">${p.kindIcon(it)}<span class="h-cal-b__tt">${esc(it.title)}</span>${it.stack ? `<span class="h-cal-x h-num">×${it.stack}</span>` : ""}</span>${m >= 45 || mt ? `<span class="h-cal-b__m">${stateOn ? p.stateTag(it, risk) + " " : ""}${mt ? mt + " · " : ""}<span class="h-num">${it.start}–${it.end}</span>${it.progress ? ` · <span class="h-num">${it.progress}</span>` : ""}</span>` : ""}</a>${nowIn}</li>`;
  };

  const [wk, dn] = today.label.split(" ");
  const nav = `<header class="h-mcal-nav"><div class="h-mcal-nav__t"><h1 class="h-mcal-h1">${LONGDAY[wk]} ${dn} Dec</h1><p class="h-mcal-sub h-num">${today.today ? "Today" : o.sub || today.label} · ${dur(cap.planned)} planned · ${dur(cap.free)} free</p></div>
<button class="button button--tertiary button--sm h-mcal-view" type="button" aria-haspopup="menu" aria-label="View: Day. Change view"><span>Day</span>${ic("chevdown", 14)}</button>${btn("New Todo", { v: "ghost", only: true, icon: ic("plus", 20) })}</header>`;
  const daysBar = `<div class="h-mcal-days" role="tablist" aria-label="Days">${sw}</div>`;
  const defTop = `<div class="h-mcal-top">
<a class="h-mcal-dl" href="${ctx.href("m-todo")}">${ic("flag", 14)}<span class="h-mcal-dl__t"><strong>No deadlines today</strong><span>Next: Mon 16 · <span class="h-cal-id">${nextDl.deadlines[0].todo}</span> ${esc(nextDl.deadlines[0].title)}</span></span>${ic("chevron", 14)}</a>
<div class="h-mcal-sched">${ic("wand", 16)}<span class="h-mcal-sched__t"><strong>Scheduler moved ${C.scheduler.proposal.changes} blocks</strong><span class="h-num">Up to date · last run ${C.scheduler.lastRun}</span></span><button class="button button--secondary button--sm" type="button">Review</button><button class="button button--tertiary button--sm" type="button">Undo</button></div>
</div>`;
  const top = o.top ? o.top(p, today) : defTop;
  const secs = calSections(p, { mobile: true });
  return `<div class="h-m h-mcal ${o.cls || ""}">${nav}${daysBar}${top}
<main class="h-mcal-tl"><ol class="h-mcal-list">${rows.map(row).join("")}</ol>
<div class="h-mcal-secs">${secs.risk}${secs.uns}${secs.rep}<a class="button button--secondary h-mcal-all" href="#" aria-label="View all: open the week view">${ic("calendar", 20)}<span>View all</span><span class="h-mcal-all__h">Week view</span>${ic("chevron", 16)}</a></div>${o.scrollLists ? `<script>(function(){var m=document.querySelector("main.h-mcal-tl"),go=function(){m.scrollTop=m.scrollHeight};go();addEventListener("load",go);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(go)})()</script>` : ""}${o.scrollSel ? `<script>(function(){var r=document.getElementById("h-mcal-picked");if(r){var m=r.closest("main");m.scrollTop+=r.getBoundingClientRect().top-m.getBoundingClientRect().top-6}})()</script>` : ""}</main>
${k.tabBar("calendar")}${o.overlay || ""}
</div>`;
}

export const css = px(String.raw`
/* ============ calendar (desktop) ============ */
.h-cal{display:flex;flex-direction:column;min-height:0;padding:var(--s3) var(--s3) 0 var(--s6);--hh:53px}
.h-cal-head{display:flex;align-items:center;gap:var(--s3);min-height:44px;padding-bottom:var(--s2);padding-right:var(--s2)}
.h-cal-head .h-h1{margin-right:var(--s2)}
.h-cal-nav{display:flex;align-items:center;gap:2px}
.h-cal-nav .button--icon-only{width:32px;min-width:32px;color:var(--ink-2)}
.h-cal-range{font-size:var(--fs-lg);font-weight:600;line-height:1.5rem}
.h-cal-sync{display:inline-flex;align-items:center;gap:var(--s2);height:32px;padding:0 var(--s3);border-radius:16px;background:var(--surface-secondary);font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
.h-cal-sync strong{color:var(--foreground);font-weight:600}
.h-cal-sync>.ic:first-child{color:var(--foreground)}
.h-cal-sync__ok{color:var(--success-soft-foreground)}
.h-cal-views .tabs__tab{width:auto;padding:0 var(--s3);white-space:nowrap}
.h-cal-main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:var(--s3)}
.h-cal-left{display:flex;flex-direction:column;gap:var(--s2);min-height:0;min-width:0;padding-bottom:var(--s3)}

/* scheduler bar */
.h-cal-sched{display:flex;align-items:center;gap:var(--s3);padding:6px var(--s2) 6px var(--s3);border-radius:var(--r-lg);background:var(--accent-soft);color:var(--foreground);min-height:52px}
.h-cal-sched__ic{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:var(--r-md);background:var(--surface);color:var(--accent-soft-foreground);flex:none}
.h-cal-sched__st{display:flex;flex-direction:column;min-width:0;flex:none}
.h-cal-sched__t{display:flex;align-items:center;gap:var(--s2);line-height:1.25rem}
.h-cal-sched__t .chip{background:var(--surface)}
.h-cal-sched__s{font-size:var(--fs-xs);color:color-mix(in oklab,var(--accent-soft-foreground) 70%,var(--foreground));line-height:1rem}
.h-cal-run.button{--button-bg:var(--surface);background:var(--surface)}
.h-cal-sched__sep{width:1px;align-self:stretch;margin:var(--s1) 0;background:color-mix(in oklab,var(--accent) 25%,transparent)}
.h-cal-prop{display:flex;flex-direction:column;min-width:0;flex:1}
.h-cal-prop__t{display:flex;align-items:center;gap:var(--s2);line-height:1.25rem}
.h-cal-prop__n{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--accent);color:var(--accent-foreground);font-size:var(--fs-xs);font-weight:600}
.h-cal-prop__s{font-size:var(--fs-xs);color:color-mix(in oklab,var(--accent-soft-foreground) 70%,var(--foreground));line-height:1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-cal-prop__a{display:flex;gap:6px;flex:none}
.h-cal-prop__a .button--secondary{--button-bg:var(--surface);background:var(--surface)}

/* grid */
.h-cal-grid{flex:1;min-height:0;overflow:auto;border-radius:var(--r-lg);background:var(--surface-secondary);position:relative}
.h-cal-sticky{position:sticky;top:0;z-index:4;background:var(--surface-secondary);border-bottom:1px solid var(--separator)}
.h-cal-row{display:grid;grid-template-columns:var(--cols)}
.h-cal-row>*+*{border-left:1px solid var(--separator)}
.h-cal-corner,.h-cal-lab{display:flex;align-items:center;justify-content:flex-end;padding-right:var(--s2);font-size:11px;font-weight:600;color:var(--ink-2)}
.h-cal-dh{display:flex;flex-direction:column;gap:4px;padding:6px var(--s2) var(--s2);min-width:0}
.h-cal-dh__r{display:flex;align-items:baseline;gap:6px}
.h-cal-dh__d{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-cal-dh__n{font-size:var(--fs-lg);font-weight:600;line-height:1.5rem}
.h-cal-dh.is-today .h-cal-dh__d,.h-cal-dh.is-today .h-cal-dh__n{color:var(--accent-soft-foreground)}
.h-cal-today{margin-left:auto;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:10px;background:var(--accent);color:var(--accent-foreground);font-size:11px;font-weight:600;align-self:center}
.h-cal-dh--we{align-items:center;justify-content:flex-start;gap:0;padding:var(--s2) 2px;background:var(--surface-tertiary, var(--default))}
.h-cal-dh--we .h-cal-dh__n{font-size:var(--fs-md);color:var(--ink-2)}
.h-cal-cap{display:flex;flex-direction:column;gap:4px}
.h-cal-cap__bar{display:flex;height:6px;border-radius:3px;background:var(--surface);overflow:hidden}
.h-cal-cap__bar i{display:block;height:100%}
.h-cal-cap__p{background:var(--accent)}
.h-cal-cap__b{background:color-mix(in oklab,var(--foreground) 30%,var(--surface))}
.h-cal-cap__t{display:flex;justify-content:space-between;gap:4px;font-size:11px;line-height:1rem;color:var(--ink-2);white-space:nowrap}
.h-cal-cap__t span:first-child{color:var(--foreground);font-weight:500}
.h-cal-cap__off{display:inline-flex;align-items:center;gap:4px;height:26px;font-size:var(--fs-xs);font-weight:500;color:var(--ink-2)}
.h-cal-dl{display:flex;flex-direction:column;gap:2px;padding:3px 4px;min-height:44px;min-width:0}
.h-cal-dl--we,.h-cal-er--we{background:var(--surface-tertiary, var(--default))}
.h-cal-dlc{display:flex;flex-direction:column;gap:0;padding:4px var(--s2);border-radius:var(--r-sm);background:var(--warning-soft);color:var(--warning-soft-foreground);min-width:0;border:1px solid color-mix(in oklab,var(--warning) 35%,transparent)}
.h-cal-dlc.is-hard{background:var(--danger-soft);color:var(--danger-soft-foreground);border-color:color-mix(in oklab,var(--danger) 35%,transparent)}
.h-cal-dlc__h{display:flex;align-items:center;gap:4px;font-size:11px;font-weight:600;line-height:1rem}
.h-cal-dlc__t{font-size:var(--fs-xs);line-height:1rem;color:var(--foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-cal-hard{display:inline-flex;align-items:center;height:16px;padding:0 5px;margin-left:auto;border-radius:8px;background:color-mix(in oklab,var(--danger) 78%,black);color:#fff;font-size:11px;font-weight:600;line-height:1}
.h-cal-props .h-cal-hard{margin-left:4px}
.h-cal-er{display:flex;align-items:center;padding:3px 4px;min-height:32px;min-width:0}
.h-cal-ec{display:flex;align-items:center;gap:5px;width:100%;height:26px;padding:0 var(--s2);border:1px dashed color-mix(in oklab,var(--success) 45%,transparent);border-radius:var(--r-sm);background:color-mix(in oklab,var(--success) 8%,var(--surface));color:var(--success-soft-foreground);font:inherit;font-size:11px;font-weight:500;cursor:pointer;min-width:0}
.h-cal-ec.is-done{border-style:solid;color:var(--ink-2);background:var(--surface)}
.h-cal-ec__t{color:var(--foreground);font-weight:600}
.h-cal-ec.is-done .h-cal-ec__t{color:var(--ink-2);text-decoration:line-through}
.h-cal-ec__k{margin-left:auto;white-space:nowrap}
.h-cal-ec>span{white-space:nowrap}
.h-cal-body{display:grid;grid-template-columns:var(--cols);position:relative;height:calc(var(--hh) * 11 + 12px);padding-top:6px}
.h-cal-lines{position:absolute;left:52px;right:0;top:6px;bottom:0;pointer-events:none}
.h-cal-lines i{position:absolute;left:0;right:0;border-top:1px solid var(--separator)}
.h-cal-gut{position:relative}
.h-cal-hr{position:absolute;right:var(--s2);transform:translateY(-50%);font-size:11px;color:var(--ink-2);line-height:1}
.h-cal-hr:first-child{transform:translateY(-2px)}
.h-cal-nowlbl{position:absolute;right:4px;transform:translateY(-50%);padding:1px 5px;border-radius:6px;background:color-mix(in oklab,var(--danger) 78%,black);color:#fff;font-size:11px;font-weight:600;line-height:1rem;z-index:3}
.h-cal-col{position:relative;border-left:1px solid var(--separator);min-width:0}
.h-cal-col.is-today{background:color-mix(in oklab,var(--accent) 4%,var(--surface-secondary))}
.h-cal-col--we{background:var(--surface-tertiary, var(--default));display:flex;justify-content:center}
.h-cal-we{writing-mode:vertical-rl;transform:rotate(180deg);margin-top:var(--s6);font-size:var(--fs-xs);font-weight:500;color:var(--ink-2);height:max-content}
.h-cal-col.is-off{background:repeating-linear-gradient(135deg,transparent 0 7px,color-mix(in oklab,var(--foreground) 6%,transparent) 7px 8px)}
.h-cal-offlabel{position:absolute;left:var(--s2);right:var(--s2);top:calc(var(--hh) * 1.2);display:flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface);color:var(--ink-2);font-size:var(--fs-xs);font-weight:600;text-align:center}
.h-cal-now{position:absolute;left:-1px;right:0;z-index:3;height:0;border-top:2px solid var(--danger);pointer-events:none}
.h-cal-now i{position:absolute;left:-5px;top:-6px;width:10px;height:10px;border-radius:50%;background:var(--danger)}

/* blocks: full tinted fill + full border, a leading icon names the kind */
.h-cal-b{position:absolute;left:4px;right:4px;z-index:1;display:flex;flex-direction:column;align-items:stretch;gap:1px;padding:4px var(--s2);border-radius:var(--r-sm);border:1px solid var(--bb);background:var(--bf);color:var(--foreground);font:inherit;text-align:left;cursor:pointer;overflow:hidden;min-width:0;transition:box-shadow .15s}
.h-cal-b:hover{box-shadow:0 2px 8px rgb(0 0 0 / .1)}
.h-cal-b--s{justify-content:center;padding:2px var(--s2)}
.h-cal-b--m{justify-content:center;padding:2px var(--s2)}
.h-cal-b--work{--bf:color-mix(in oklab,var(--accent) 13%,var(--surface));--bb:color-mix(in oklab,var(--accent) 35%,transparent);--bi:var(--accent-soft-foreground)}
.h-cal-b--fixed{--bf:color-mix(in oklab,oklch(58% .17 295) 13%,var(--surface));--bb:color-mix(in oklab,oklch(58% .17 295) 45%,transparent);--bi:color-mix(in oklab,oklch(58% .17 295) 60%,var(--foreground))}
.h-cal-b--busy{--bf:var(--default);--bb:color-mix(in oklab,var(--foreground) 10%,transparent);--bi:var(--ink-2)}
.h-cal-b--repeat{--bf:color-mix(in oklab,var(--success) 13%,var(--surface));--bb:color-mix(in oklab,var(--success) 40%,transparent);--bi:var(--success-soft-foreground)}
.h-cal-b.is-done{--bf:var(--surface);--bb:color-mix(in oklab,var(--foreground) 12%,transparent);--bi:var(--success-soft-foreground)}
.h-cal-b.is-done .h-cal-b__tt{color:var(--ink-2);text-decoration:line-through}
.h-cal-b.is-sug{border-style:dashed;--bf:var(--surface)}
.h-cal-b.is-sug .h-cal-b__tt{font-style:italic}
.h-cal-b.is-risk{--bb:color-mix(in oklab,var(--warning) 75%,transparent);border-width:1.5px}
.h-cal-stack{position:absolute;left:9px;right:0;z-index:0;border-radius:var(--r-sm);border:1px solid color-mix(in oklab,var(--success) 40%,transparent);background:color-mix(in oklab,var(--success) 8%,var(--surface))}
.h-cal-b.is-sel{z-index:2;border:2px solid var(--accent);box-shadow:0 4px 14px rgb(0 0 0 / .14);overflow:visible}
.h-cal-b__t{display:flex;align-items:center;gap:5px;min-width:0;font-size:var(--fs-xs);font-weight:600;line-height:1rem}
.h-cal-b__t>.ic{color:var(--bi);flex:none}
.h-cal-b__tt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-cal-x{flex:none;display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:8px;background:var(--success);color:var(--success-foreground);font-size:11px;font-weight:700;line-height:1}
.h-cal-b__m{display:block;font-size:11px;line-height:.9375rem;color:var(--ink-2);min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.h-cal-b__m .h-cal-risk{margin-right:4px}
.h-cal-b__m .h-cal-risk .ic{vertical-align:-2px}
.h-cal-b__row{display:flex;align-items:center;gap:6px;min-width:0}
.h-cal-b__row .h-cal-b__t{flex:1}
.h-cal-b__m--in{flex:none;white-space:nowrap;display:inline-flex}
.h-cal-id{font-family:var(--mono);font-size:11px;font-weight:500}
.h-cal-risk{display:inline;font-weight:600;color:var(--warning-soft-foreground)}
.h-cal-risk .ic{vertical-align:-2px;margin-right:3px}
.h-cal-b__pgbar{position:absolute;left:var(--s2);right:var(--s2);bottom:5px;height:3px;border-radius:2px;background:color-mix(in oklab,var(--accent) 22%,var(--surface));overflow:hidden}
.h-cal-b__pgbar i{display:block;height:100%;background:var(--accent)}
.h-cal-grip{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;color:var(--accent-soft-foreground);cursor:grab}
.h-cal-resize{position:absolute;bottom:-9px;left:50%;transform:translateX(-50%);display:inline-flex;align-items:center;justify-content:center;width:28px;height:14px;border-radius:7px;background:var(--surface);border:1.5px solid var(--accent);color:var(--accent-soft-foreground)}
/* zero-length markers */
.h-cal-mk{position:absolute;left:0;right:0;z-index:2;height:0;border-top:2px dashed var(--mk)}
.h-cal-mk--dispatch{--mk:var(--accent)}
.h-cal-mk--due{--mk:var(--danger);border-top-style:solid}
.h-cal-mk__tag{position:absolute;left:4px;right:4px;display:flex;align-items:flex-start;gap:5px;padding:4px var(--s2);border-radius:var(--r-sm);background:var(--surface);border:1px solid color-mix(in oklab,var(--mk) 45%,transparent);color:color-mix(in oklab,var(--mk) 60%,var(--foreground));font-size:11px;line-height:.9375rem}
.h-cal-mk--dispatch .h-cal-mk__tag{bottom:3px}
.h-cal-mk--due .h-cal-mk__tag{top:4px}
.h-cal-mk__tag>.ic{margin-top:1px;flex:none}
.h-cal-mk__t{display:flex;flex-direction:column;min-width:0}
.h-cal-mk__t strong{font-weight:600}
.h-cal-mk__t>span{color:var(--foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* side panel */
.h-cal-side{display:flex;flex-direction:column;gap:var(--s3);min-height:0;padding:0 0 52px}
.h-cal-sel{display:flex;flex-direction:column;gap:10px;padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--overlay);box-shadow:var(--overlay-shadow);border:1px solid color-mix(in oklab,var(--accent) 35%,transparent);flex:none}
.h-cal-sel__h{display:flex;align-items:flex-start;gap:var(--s2)}
.h-cal-sel__ic{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:var(--r-sm);background:var(--accent-soft);color:var(--accent-soft-foreground);flex:none;margin-top:2px}
.h-cal-sel__tt{flex:1;min-width:0}
.h-cal-sel__id{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-cal-sel__t{font-size:var(--fs-md);font-weight:600;line-height:1.375rem}
.h-cal-sel__h .button{color:var(--ink-2)}
.h-cal-sel__b{display:flex;align-items:center;gap:6px;font-size:.8125rem;font-weight:500}
.h-cal-sel__b .ic{color:var(--ink-2)}
.h-cal-sel__pg{display:flex;flex-direction:column;gap:2px}
.h-cal-sel__pg .meter{gap:4px}
.h-cal-sel__pg .label,.h-cal-sel__pg .meter__output{font-size:var(--fs-xs)}
.h-cal-sel__pgt{font-size:var(--fs-xs);color:var(--ink-2)}
.h-cal-props{display:grid;grid-template-columns:1fr 1fr;gap:var(--s2) var(--s3);padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-cal-prop2 dt{font-size:11px;font-weight:500;color:var(--ink-2);line-height:1rem}
.h-cal-prop2 dd{margin:0;font-size:.8125rem;font-weight:500;line-height:1.25rem;display:flex;align-items:center;white-space:nowrap}
.h-cal-sel__sw{display:flex;flex-direction:column;gap:2px}
.h-cal-sel__sw{flex-direction:row !important;align-items:center;justify-content:space-between}
.h-cal-sel__swh{font-size:var(--fs-xs);color:var(--ink-2)}
.h-cal-sel__pb{display:flex;align-items:flex-start;gap:6px;padding:6px var(--s2);border-radius:var(--r-md);background:var(--surface-secondary);font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-cal-sel__pb strong{color:var(--foreground);font-weight:600}
.h-cal-sel__pb .ic{flex:none;margin-top:1px}
.h-cal-sel__a{display:flex;flex-wrap:wrap;gap:6px}
.h-cal-sel__a .button{flex:1 0 auto}
.h-cal-side__scroll{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:var(--s3);padding:var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-cal-sec{display:flex;flex-direction:column;gap:4px}
.h-cal-sec+.h-cal-sec,.h-cal-note+.h-cal-sec{border-top:1px solid var(--separator);padding-top:var(--s3)}
.h-cal-sec__h{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);line-height:1rem;min-height:20px}
.h-cal-sec__h .h-count{background:var(--surface);height:18px;min-width:18px;font-size:11px}
.h-cal-sec__hint{margin-left:auto;font-weight:500}
.h-cal-li{display:flex;flex-direction:column;gap:1px;padding:6px var(--s2);border-radius:var(--r-md);background:var(--surface);min-width:0}
a.h-cal-li:hover{background:var(--surface-tertiary, var(--default))}
.h-cal-li--risk{border:1px solid color-mix(in oklab,var(--warning) 55%,transparent)}
.h-cal-li--drag{flex-direction:row;align-items:center;gap:4px;padding-left:2px;cursor:grab}
.h-cal-li__grip{display:inline-flex;align-items:center;justify-content:center;width:22px;height:32px;border:0;border-radius:6px;background:none;color:var(--ink-2);cursor:grab;flex:none}
.h-cal-li__b{display:flex;flex-direction:column;min-width:0;flex:1}
.h-cal-li__t{display:flex;align-items:center;gap:6px;font-size:.8125rem;font-weight:500;line-height:1.25rem;min-width:0}
.h-cal-li__t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
.h-cal-li__s{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-cal-li__btn.button{height:28px;min-height:28px;padding:0 8px;font-size:var(--fs-xs);color:var(--accent-soft-foreground);flex:none}
.h-cal-kind{display:inline-flex;align-items:center;height:18px;padding:0 6px;margin-left:6px;border-radius:9px;border:1px dashed color-mix(in oklab,var(--success) 50%,transparent);color:var(--success-soft-foreground);font-size:11px;font-weight:600;vertical-align:1px}
.h-cal-kind.is-must{border-style:solid;background:var(--success-soft)}
.h-cal-note{display:flex;align-items:flex-start;gap:var(--s2);padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface);font-size:var(--fs-xs);line-height:1.1rem;color:var(--ink-2)}
.h-cal-note strong{color:var(--foreground);font-weight:600}
.h-cal-note .ic{flex:none;margin-top:1px}
.h-cal-legend{display:grid;grid-template-columns:1fr 1fr;gap:6px var(--s2)}
.h-cal-legend li{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);line-height:1rem;min-width:0}
.h-cal-sw{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;border:1px solid var(--bb);background:var(--bf);color:var(--bi);flex:none}
.h-cal-sw--work{--bf:color-mix(in oklab,var(--accent) 13%,var(--surface));--bb:color-mix(in oklab,var(--accent) 35%,transparent);--bi:var(--accent-soft-foreground)}
.h-cal-sw--fixed{--bf:color-mix(in oklab,oklch(58% .17 295) 13%,var(--surface));--bb:color-mix(in oklab,oklch(58% .17 295) 45%,transparent);--bi:color-mix(in oklab,oklch(58% .17 295) 60%,var(--foreground))}
.h-cal-sw--busy{--bf:var(--default);--bb:color-mix(in oklab,var(--foreground) 10%,transparent);--bi:var(--ink-2)}
.h-cal-sw--repeat{--bf:color-mix(in oklab,var(--success) 13%,var(--surface));--bb:color-mix(in oklab,var(--success) 40%,transparent);--bi:var(--success-soft-foreground)}
.h-cal-sw--deadline{--bf:var(--danger-soft);--bb:color-mix(in oklab,var(--danger) 35%,transparent);--bi:var(--danger-soft-foreground)}
.h-cal-sw--off{--bf:var(--surface);--bb:color-mix(in oklab,var(--foreground) 14%,transparent);--bi:var(--ink-2)}

/* ============ calendar (phone): Day view ============ */
.h-mcal{grid-template-rows:auto auto auto minmax(0,1fr) auto}
.h-mcal-nav{display:flex;align-items:center;gap:var(--s1);padding:var(--s3) var(--s2) var(--s2) var(--s4)}
.h-mcal-nav__t{flex:1;min-width:0}
.h-mcal-h1{font-size:var(--fs-xl);font-weight:700;line-height:1.75rem;letter-spacing:-.015em}
.h-mcal-sub{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-mcal-view{gap:4px;padding:0 var(--s3)}
.h-mcal-days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;padding:0 var(--s3) var(--s2)}
.h-mcal-day{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;min-height:60px;border:0;border-radius:var(--r-md);background:none;font:inherit;color:var(--foreground);cursor:pointer;padding:4px 0}
.h-mcal-day__w{font-size:11px;font-weight:600;color:var(--ink-2);line-height:1rem}
.h-mcal-day__n{font-size:var(--fs-md);font-weight:600;line-height:1.25rem}
.h-mcal-day.is-on{background:var(--accent);color:var(--accent-foreground)}
.h-mcal-day.is-on .h-mcal-day__w{color:var(--accent-foreground)}
.h-mcal-day.is-we{background:var(--surface-secondary)}
.h-mcal-day.is-we .h-mcal-day__n{color:var(--ink-2)}
.h-mcal-dot{width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.7;margin-top:2px}
.h-mcal-nodot{height:7px}
.h-mcal-off{font-size:11px;font-weight:600;line-height:.875rem;padding:0 5px;border-radius:7px;background:var(--default);color:var(--default-foreground)}
.h-mcal-day.is-off .h-mcal-day__n{color:var(--ink-2)}
.h-mcal-top{display:flex;flex-direction:column;gap:6px;padding:0 var(--s3) var(--s2)}
.h-mcal-dl{display:flex;align-items:center;gap:var(--s2);min-height:48px;padding:6px var(--s3);border-radius:var(--r-md);background:var(--surface-secondary);color:var(--ink-2)}
.h-mcal-dl__t{display:flex;flex-direction:column;flex:1;min-width:0;font-size:var(--fs-xs);line-height:1rem}
.h-mcal-dl__t strong{color:var(--foreground);font-size:.8125rem;font-weight:600;line-height:1.25rem}
.h-mcal-dl__t>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-mcal-sched{display:flex;align-items:center;gap:var(--s2);min-height:52px;padding:4px 4px 4px var(--s3);border-radius:var(--r-md);background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-mcal-sched>.ic{flex:none}
.h-mcal-sched__t{display:flex;flex-direction:column;flex:1;min-width:0;font-size:var(--fs-xs);line-height:1rem;color:color-mix(in oklab,var(--accent-soft-foreground) 70%,var(--foreground))}
.h-mcal-sched__t strong{font-size:.8125rem;line-height:1.25rem;color:var(--foreground);font-weight:600}
.h-mcal-sched .button{--button-bg:var(--surface);background:var(--surface)}
.h-mcal-tl{min-height:0;overflow:auto;padding:var(--s1) 0 var(--s3)}
.h-mcal-list{padding-right:var(--s3)}
.h-mcal-secs{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) var(--s3) var(--s2)}
.h-mcal-secs .h-cal-tsec{padding:var(--s2);gap:6px}
.h-mcal-secs .h-cal-sec__h{min-height:28px;font-size:.8125rem}
.h-mcal-secs .h-cal-li{min-height:44px;justify-content:center;padding:6px var(--s3)}
.h-mcal-secs .h-cal-li--drag{padding:0 6px 0 0;flex-direction:row;align-items:center;gap:2px}
.h-mcal-secs .h-cal-li__grip{width:44px;height:44px}
.h-mcal-secs .h-cal-li__t{font-size:var(--fs-sm);line-height:1.25rem;white-space:normal}
.h-mcal-secs .h-cal-li__s{font-size:var(--fs-xs);white-space:normal}
.h-mcal-secs .h-cal-li__btn.button{height:44px;min-height:44px;padding:0 var(--s3);font-size:.8125rem}
.h-mcal-all.button{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:48px;padding:0 var(--s4);font-weight:600;font-size:var(--fs-sm);margin-top:var(--s1)}
.h-mcal-all.button>span:first-of-type{flex:1;text-align:left}
.h-mcal-all__h{font-weight:500;font-size:var(--fs-xs);color:var(--ink-2)}
.h-mcal-all.button>.ic:last-child{color:var(--ink-2)}
.h-mcal-list{display:flex;flex-direction:column;gap:4px}
.h-mcal-r{display:grid;grid-template-columns:56px minmax(0,1fr);position:relative}
.h-mcal-t{display:flex;flex-direction:column;align-items:flex-end;padding:4px var(--s2) 0 0;font-size:var(--fs-xs);font-weight:500;color:var(--ink-2);line-height:1rem}
.h-mcal-t__e{font-size:11px;font-weight:600;color:var(--ink-2)}
.h-mcal-b.h-cal-b{position:relative;left:auto;right:auto;height:100%;justify-content:flex-start;gap:4px;padding:3px var(--s3) 0;border-radius:var(--r-md)}
.h-mcal-b .h-cal-b__t{font-size:.8125rem;line-height:1.125rem}
.h-mcal-b .h-cal-b__m{font-size:var(--fs-xs);line-height:1rem}
.h-mcal-stack{left:62px;right:-4px;top:5px;bottom:-5px;border-radius:var(--r-md)}
.h-mcal-gap{display:grid;grid-template-columns:56px minmax(0,1fr);align-items:center;min-height:24px}
.h-mcal-gap .h-mcal-t{padding-top:0}
.h-mcal-gap__l{display:flex;align-items:center;gap:var(--s2);font-size:var(--fs-xs);color:var(--ink-2);padding-left:var(--s3)}
.h-mcal-gap__l::after{content:"";flex:1;border-top:1px dashed var(--separator)}
.h-mcal-now{position:absolute;left:52px;right:-4px;z-index:3;margin-top:-1px;height:0;border-top:2px solid var(--danger);pointer-events:none}
.h-mcal-now i{position:absolute;left:0;top:-6px;width:10px;height:10px;border-radius:50%;background:var(--danger)}
.h-mcal-now span{position:absolute;left:-50px;top:-9px;padding:0 4px;border-radius:5px;background:color-mix(in oklab,var(--danger) 78%,black);color:#fff;font-size:11px;font-weight:600;line-height:1rem}

/* ============ the calendar is a regular tab in pane 1, beside its section sidebar ============ */
.h-cal-tab{min-width:0}
.h-cal-tab .h-pagehead{flex-wrap:wrap;gap:var(--s2) var(--s3);min-height:44px;padding-bottom:var(--s2)}
.h-cal-tab .h-pagehead__a{gap:var(--s2);min-width:0}
.h-pane--cal .h-cal-left{flex:1;gap:6px;padding-bottom:var(--s2)}
.h-pane--cal .h-cal-sched{gap:var(--s2);min-height:48px;padding-top:4px;padding-bottom:4px}
.h-pane--cal .h-cal-sched__st{flex:0 1 auto;min-width:0}
.h-pane--cal .h-cal-prop{flex:1 0 0}
.h-pane--cal .h-cal-prop__t{white-space:nowrap}
.h-pane--cal .h-cal-prop__t strong{overflow:hidden;text-overflow:ellipsis}
.h-pane--cal .h-cal-sched__s{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-pane--cal .h-cal-run.button{width:32px;min-width:32px}
.h-pane--cal .h-cal-col{overflow:visible}
.h-pane--cal .h-cal-dl{min-height:0}
.h-cal-dlc__h{white-space:nowrap}
.h-cal-tab .h-cal-ec{overflow:hidden}
.h-cal-tab .h-cal-ec__t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-cal-tab .h-cal-ec .h-num{flex:none}
.h-cal-tab .h-cal-ec__k{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.h-cal-tab .h-cal-ec{position:relative}
.h-cal-mk__t strong,.h-cal-mk__t>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-pane--cal .h-cal-mk__tag{padding:3px 6px;gap:4px}
.h-pane--cal .h-cal-b--l{padding:2px var(--s2);justify-content:center}
.h-pane--cal .h-cal-tab,.h-cal-tab{--hh:39px}
.h-cal-pop{position:absolute;left:calc(100% + 10px);width:300px;z-index:6;gap:var(--s2);padding:var(--s3)}
.h-cal-pop .h-cal-props{gap:6px var(--s3)}
.h-cal-pop{top:6px}
.h-cal-body>.h-cal-pop{left:auto;right:2px;width:296px}
.h-cal-tsec{display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:var(--r-lg);background:var(--surface-secondary);min-width:0}
.h-cal-dh__off{font-size:11px;font-weight:500;color:var(--ink-2);line-height:1rem}
.h-cal-b__pgi{display:inline-block;width:22px;height:4px;margin-right:4px;border-radius:2px;background:color-mix(in oklab,var(--accent) 22%,var(--surface));overflow:hidden;vertical-align:1px}
.h-cal-b__pgi i{display:block;height:100%;background:var(--accent)}
`);
