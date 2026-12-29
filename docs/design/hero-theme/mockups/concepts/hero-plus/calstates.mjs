import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";
import { calendarScreen, mCalendarScreen, calIcon as li, calParts, schedBar } from "./calendar.mjs";
import { settingsTab, boardParts } from "./pages.mjs";
import { chatPaneBody } from "./chat.mjs";
import { calSidebar, schedLine } from "./calside.mjs";

// Hero · Advanced: the calendar states the first mock-ups do not draw (spec 013).
// Every screen reuses the calendar renderer, the shell and the shared primitives (one dialog, popover, menu, tabs);
// only data (calendarStates in data-v4) and a few state styles are new.

const clone = o => JSON.parse(JSON.stringify(o));
const DAYSTART = 8 * 60;
const toMin = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const H = m => `calc(var(--hh) * ${((m - DAYSTART) / 60).toFixed(4)})`;
const field = (label, ctrl, { hint = "", cls = "" } = {}) => `<div class="h-fld ${cls}"><span class="h-fld__l">${label}</span>${ctrl}${hint ? `<span class="h-fld__h">${hint}</span>` : ""}</div>`;

function helpers(ctx) {
  const k = kit(ctx);
  const { ic } = k;
  const select = (value, label, cls = "") => `<div class="select"><button class="select__trigger h-sel ${cls}" type="button" aria-label="${esc(label)}: ${esc(value)}"><span class="select__value">${esc(value)}</span><span class="select__indicator">${ic("chevdown", 16)}</span></button></div>`;
  const input = (value, label, { cls = "", mono = false, type = "text", ph = "" } = {}) => `<input class="input input--secondary h-in ${mono ? "h-mono" : ""} ${cls}" type="${type}" value="${esc(value)}" aria-label="${esc(label)}" ${ph ? `placeholder="${esc(ph)}"` : ""}>`;
  const stateChip = (state, { sm = true } = {}) => state === "miss"
    ? `<span class="h-statechip h-statechip--miss ${sm ? "" : "is-lg"}">${ic("warn", 14)}Will miss</span>`
    : `<span class="h-statechip h-statechip--risk">${ic("warn", 14)}At risk</span>`;
  return { k, ic, select, input, stateChip };
}

// ============================================================== cal-side (desktop)
// The moment after clicking the Calendar rail item: the Calendar sidebar on today, and the panes exactly as they
// were (the chat tabs; no Calendar tab yet: "View all" is what opens it). The sidebar only opens things.
export function calSideScreen(ctx) {
  const p = calParts(ctx, { isSel: () => false });
  const side = calSidebar(ctx, p, { hover: (d, it) => it.todo === "ME-17" && it.start === "14:00" });
  return shell(ctx, { rail: "calendar", sidebar: side, a1: "chat", focus: 1, body1: chatPaneBody(ctx), label1: "Nightly export streaming", cls1: "h-pane--chat" });
}

// ============================================================== cal-risk (desktop)
// A deadline warning open on a block (FR-032, FR-033) and a day over capacity (FR-035).
export function calRiskScreen(ctx) {
  const { data } = ctx;
  const R = data.calendarStates.risk;
  const { k, ic, stateChip } = helpers(ctx);
  const { btn } = k;
  const C = clone(data.calendar);
  C.days[3].items = R.monday;
  C.days[4].deadlines = [{ todo: R.todo, title: R.title, time: "16:00", hard: false, state: "miss" }, ...C.days[4].deadlines];
  C.atRisk = R.atRisk;
  const O = R.over;

  const dayHead = (d, html) => d.key !== "mon16" ? html : `<div class="h-cal-dh is-over"><p class="h-cal-dh__r"><span class="h-cal-dh__d">Mon</span><span class="h-cal-dh__n h-num">16</span></p>
<div class="h-cal-cap" role="img" aria-label="Over capacity by ${O.by}: ${O.planned} planned of ${O.free} free">
<div class="h-cal-cap__bar" aria-hidden="true"><i class="h-cal-cap__p" style="width:82%"></i><i class="h-cal-cap__b" style="width:16%"></i></div>
<p class="h-cal-cap__t h-num" aria-hidden="true"><span>${O.planned}</span><span class="h-cal-over">${ic("warn", 12)}Over ${O.by}</span></p></div></div>`;

  const bar = p => schedBar(p, { mode: "warn", warnN: R.atRisk.length, line: `${R.atRisk.length} Todos will miss their deadlines`, sub: `${R.atRisk[0].todo} is short by ${R.short} · ${R.atRisk[1].todo} has no room on ${O.day}`, reviewOpen: true });

  const notice = `<section class="h-cal-notice" aria-label="Day over capacity"><span class="h-cal-notice__ic">${ic("warn", 16)}</span>
<p class="h-cal-notice__t"><strong>${O.day} is over capacity by ${O.by}.</strong> ${esc(O.why)} Moving ${esc(O.moves)} makes room.</p>
${btn("Move lowest-priority work", { v: "secondary", icon: ic("moveTo", 14), cls: "h-cal-notice__b" })}</section>`;

  const f = R.fixes.map(x => `<li><button class="h-fix ${x.best ? "is-best" : ""}" type="button"><span class="h-fix__ic">${ic(x.icon, 16)}</span><span class="h-fix__t"><span class="h-fix__l">${esc(x.label)}</span><span class="h-fix__e">${esc(x.effect)}${x.best ? ` · <b>Quickest</b>` : ""}</span></span></button></li>`).join("");
  const card = `<section class="h-cal-sel h-cal-pop h-rk" role="dialog" aria-label="Deadline warning: ${esc(R.title)}">
<header class="h-cal-sel__h"><span class="h-cal-sel__ic h-rk__ic">${ic("warn", 16)}</span><div class="h-cal-sel__tt"><p class="h-cal-sel__id"><span class="h-cal-id">${R.todo}</span> · ${esc(R.board)} · ${esc(R.block)}</p><h3 class="h-cal-sel__t">${esc(R.title)}</h3></div>${stateChip("miss")}${btn("Close", { v: "ghost", only: true, icon: ic("x", 16), cls: "h-tiny" })}</header>
<div class="h-rk__cols">
<div class="h-rk__why">
<h4 class="h-rk__h">Why</h4>
<p class="h-rk__p">Deadline <strong>${esc(R.deadline)}</strong> (${esc(R.deadlineKind.toLowerCase())}). <strong>${R.left} of work left</strong> and only <strong>${R.free} free</strong> before it.</p>
<div class="h-rk__bar" role="img" aria-label="${R.left} left: ${R.free} fits, ${R.short} does not"><i class="h-rk__fit" style="width:${(R.freeMin / R.leftMin * 100)}%"></i><i class="h-rk__gap"></i></div>
<ul class="h-rk__lg"><li><i class="h-rk__sw h-rk__sw--fit" aria-hidden="true"></i>Fits ${R.free}</li><li><i class="h-rk__sw h-rk__sw--gap" aria-hidden="true"></i>Short by ${R.short}</li></ul>
</div>
<div class="h-rk__fixes"><h4 class="h-rk__h">Quick fixes</h4><ul class="h-rk__fl">${f}</ul></div>
<div class="h-rk__took-w"><h4 class="h-rk__h">What took the time</h4>
<ul class="h-rk__took">${R.took.map(t => `<li><span class="h-rk__tk">${esc(t.what)}</span><b class="h-num">${t.amount}</b></li>`).join("")}</ul></div>
</div>
<p class="h-rk__n">Choosing a fix applies it and plans again.</p></section>`;

  // The sidebar is on Mon 16 (a day away from today, so the Today button shows): the warning belongs there too,
  // on the scheduler line, on the block ("Will miss") and in the At risk list.
  const side = { dayIndex: 3, scrollToLists: true, sel: (d, it) => it.todo === R.todo,
    sched: p => schedLine(p, { mode: "warn", line: `${R.atRisk.length} Todos will miss their deadlines`, sub: `${R.atRisk[0].todo} is short by ${R.short}`, reviewOpen: true }) };
  return calendarScreen(ctx, { C, bar, notice, card: "", leftExtra: card, dayHead, side, isSel: (d, it) => d.key === "mon16" && it.todo === R.todo });
}

// ============================================================== cal-moved (desktop)
// The banner reads "Scheduler moved N blocks · Review / Undo" (runs apply and are undone, call C17); Review is open.
export function calMovedScreen(ctx) {
  const { data } = ctx;
  const M = data.calendarStates.moved;
  const { k, ic } = helpers(ctx);
  const { btn } = k;
  const C = clone(data.calendar);
  const tag = (di, todo, start, state) => { const it = C.days[di].items.find(i => i.todo === todo && i.start === start); if (it) it.state = state; };
  tag(3, "ME-24", "15:30", "moved"); tag(0, "ME-17", "14:00", "moved"); tag(6, "ME-31", "09:30", "moved"); tag(4, "ME-26", "09:30", "new");
  C.scheduler.proposal.summary = `Wed 18 is a day off · ran ${M.ran} · ${M.sub}`;

  const KI = { moved: "arrowRight", added: "plus", removed: "trash" };
  const item = (g, x) => `<li class="h-rev__i"><p class="h-rev__t"><span class="h-cal-id">${x.todo}</span><span class="h-rev__n">${esc(x.title)}</span>${x.chunk ? `<span class="h-rev__c h-num">${x.chunk}</span>` : ""}</p>
<p class="h-rev__m h-num">${x.from ? `<span class="h-rev__from">${esc(x.from)}</span>` : ""}${x.from && x.to ? ic("arrowRight", 12) : ""}${x.to ? `<strong>${esc(x.to)}</strong>` : ""}${g.kind === "removed" ? `<span class="h-rev__gone">Removed</span>` : ""}</p>
<p class="h-rev__w"><span>Why</span>${esc(x.why)}</p></li>`;
  const groups = M.groups.map(g => `<section class="h-rev__g" aria-label="${g.label}"><h3 class="h-rev__gh">${ic(KI[g.kind], 14)}<span>${g.label}</span><span class="h-count">${g.items.length}</span></h3><ul>${g.items.map(x => item(g, x)).join("")}</ul></section>`).join("");
  const R = M.run;
  const panel = `<section class="h-rev" role="dialog" aria-label="Changes since you last looked">
<header class="h-rev__h"><span class="h-cal-sel__ic">${ic("wand", 16)}</span><div class="h-cal-sel__tt"><h2 class="h-rev__title">Changes since you last looked</h2><p class="h-cal-sel__id">Run at ${M.ran} · ${M.n} moved · ${M.sub}</p></div>${btn("Close", { v: "ghost", only: true, icon: ic("x", 16), cls: "h-tiny" })}</header>
<div class="h-rev__body">${groups}</div>
<div class="h-rev__run"><h3 class="h-rev__gh"><span>The run</span></h3>
<dl class="h-rev__dl"><div><dt>Triggered by</dt><dd>${esc(R.trigger)}</dd></div><div><dt>Ran</dt><dd class="h-num">${R.at} · ${esc(R.who)} · ${R.cost}</dd></div><div><dt>Decided against</dt><dd>${esc(R.against)}</dd></div></dl></div>
<footer class="h-rev__f">${btn("Undo run", { v: "secondary", icon: li("undo", 14) })}<span class="h-rev__fh">Puts all ${M.n + 2} changes back.</span><span class="h-grow"></span>${btn("Mark reviewed", { v: "primary", icon: ic("check", 14) })}</footer>
</section>`;

  // The sidebar's scheduler line carries the same C17 wording with Review open, and today's moved block is flagged.
  const side = { sched: p => schedLine(p, { n: M.n, reviewOpen: true }) };
  return calendarScreen(ctx, { C, bar: p => schedBar(p, { n: M.n, reviewOpen: true }), card: "", isSel: () => false, leftExtra: panel, side });
}

// ============================================================== cal-google (desktop, Settings → Calendar)
export function calGoogleScreen(ctx) {
  const { data } = ctx;
  const G = data.calendarStates.google;
  const { k, ic, input } = helpers(ctx);
  const { btn, chip, sw, tabs } = k;
  const e = G.error;

  const conn = `<div class="h-inset h-gx__conn">
<div class="h-gcal h-gx__row"><span class="h-gcal__ic">${ic("google", 20)}</span><span class="h-gcal__t"><span class="h-gcal__n">Google Calendar</span><span class="h-gcal__a h-mono">${G.account}</span></span>
<span class="h-gcal__st">${chip("Sync failing", { tone: "danger", icon: ic("alert", 12) })}<span class="h-gcal__s">${ic("clock", 12)}Last synced ${G.lastSync} today · ${G.lastSyncAgo}</span></span></div>
<div class="h-gx__err" role="alert"><span class="h-gx__eic">${ic("alert", 16)}</span><p><strong>${esc(e.title)}</strong><span>${esc(e.why)}</span></p></div>
<ol class="h-gx__steps" aria-label="Reconnect Google">
<li class="h-gx__s"><span class="h-gx__n" aria-hidden="true">1</span><div class="h-gx__b"><h3>${esc(G.steps[0].title)}</h3><p>${esc(G.steps[0].body)}</p></div>${btn("Open Google", { v: "secondary", icon: ic("open", 14) })}</li>
<li class="h-gx__s"><span class="h-gx__n" aria-hidden="true">2</span><div class="h-gx__b"><h3>${esc(G.steps[1].title)}</h3><p>${esc(G.steps[1].body)}</p><div class="h-gx__paste">${input(G.steps[1].value, "Address from the browser bar", { mono: true, cls: "h-gx__in" })}${btn("Connect", { v: "primary", icon: ic("check", 14) })}</div></div></li>
</ol></div>`;

  const seg = c => tabs([{ label: "Read", selected: c.read && !c.ignore }, { label: "Ignore", selected: c.read && c.ignore }, { label: "Off", selected: !c.read }], { label: `${c.name}: how to use this calendar`, cls: "h-gx__seg" });
  const cals = `<div class="h-inset">${G.calendars.map(c => `<div class="h-frow"><div class="h-frow__t"><span class="h-frow__l">${esc(c.name)}</span><span class="h-frow__h">${esc(c.note)}</span></div><div class="h-frow__c">${seg(c)}</div></div>`).join("")}</div>`;
  const priv = `<div class="h-inset"><div class="h-frow"><div class="h-frow__t"><span class="h-frow__l">Hide Todo titles in Google</span><span class="h-frow__h">Events read “${esc(G.hideTitles.example)}”. They are always private.</span></div><div class="h-frow__c">${sw(G.hideTitles.on, "Hide Todo titles in Google")}</div></div></div>`;
  const rules = `<div class="h-inset">${G.rules.map(r => `<div class="h-frow"><div class="h-frow__t"><span class="h-frow__l">${esc(r.when)} <span class="h-gx__v">${esc(r.value)}</span></span><span class="h-frow__h">${esc(r.then)}</span></div><div class="h-frow__c">${btn("Delete rule: " + r.value, { v: "ghost", only: true, icon: ic("trash", 16) })}</div></div>`).join("")}
<div class="h-frow h-frow--add">${btn("Add a rule", { v: "tertiary", icon: ic("plus", 14) })}<span class="h-frow__h">Or turn any single event into a Todo from the calendar.</span></div></div>`;

  const body = `<div class="h-gx">
${conn}
<h3 class="h-sset__sub">Calendars</h3><p class="h-gx__d">Read: events block work. Ignore: shown, but the time stays free for work. Off: not read.</p>${cals}
<h3 class="h-sset__sub">Privacy</h3>${priv}
<h3 class="h-sset__sub">Events that become Todos</h3>${rules}
</div>`;
  return shell(ctx, { rail: "settings", a1: "settings", focus: 1, label1: "Settings", body1: settingsTab(ctx, { title: "Calendar", body, saved: `<span class="h-sync-err" role="status">${ic("alert", 14)}Not syncing</span>` }) });
}

// ============================================================== cal-series (desktop)
// The repeating-series editor in the shared dialog, over the calendar: a stacked must-do and a skipped occurrence behind it.
export function calSeriesScreen(ctx) {
  const { data } = ctx;
  const S = data.calendarStates.series;
  const { k, ic, select, input } = helpers(ctx);
  const { btn, sw, tabs } = k;
  const C = clone(data.calendar);
  const gym = C.days[0].items[0];
  gym.done = false; gym.skipped = true;

  const week = `<div class="h-week h-ser__week" role="group" aria-label="Repeat on">${S.days.map((d, i) => `<button class="h-week__d ${S.on[i] ? "is-on" : ""}" type="button" aria-pressed="${!!S.on[i]}">${d}</button>`).join("")}</div>`;
  const kinds = S.kinds.map(x => { const on = x.id === S.kind; return `<label class="h-kind ${on ? "is-on" : ""}"><input class="h-sr" type="radio" name="kind" ${on ? "checked" : ""}><span class="h-kind__r" aria-hidden="true">${on ? ic("check", 12) : ""}</span><span class="h-kind__t"><strong>${x.label}</strong><span>${esc(x.line)}</span></span></label>`; }).join("");
  const dlg = `<div class="modal__backdrop modal__backdrop--opaque h-ser__back"><div class="h-dlg h-ser" role="dialog" aria-modal="true" aria-label="Repeating Todo: ${esc(S.title)}">
<header class="h-dlg__h"><span class="h-cal-sel__ic">${ic("repeat", 16)}</span><div class="h-cal-sel__tt"><h2 class="h-dlg__t">Repeating Todo</h2><p class="h-cal-sel__id"><span class="h-cal-id">${S.todo}</span> · ${esc(S.board)} · ${esc(S.open)}</p></div>${btn("Close", { v: "ghost", only: true, icon: ic("x", 16), cls: "h-tiny" })}</header>
<div class="h-dlg__b">
${field("Title", input(S.title, "Title"))}
<div class="h-fld"><span class="h-fld__l">Repeat</span><div class="h-ser__rule"><span class="h-ser__w">Every</span>${input(String(S.every), "Every", { cls: "h-ser__n", type: "text" })}${select(S.unit, "Unit", "h-sel--short")}<span class="h-ser__w">on</span>${week}</div></div>
<div class="h-ser__two">
<div class="h-fld"><span class="h-fld__l">When</span><div class="h-ser__fix">${sw(S.fixed, "Fixed time", { visible: true })}${input(S.time, "Start time", { cls: "h-ser__t", mono: true })}<span class="h-ser__w">for</span>${select(S.length, "Length", "h-sel--short")}</div><span class="h-fld__h">Off: placed anywhere in its week, due at the end of it.</span></div>
</div>
<div class="h-fld"><span class="h-fld__l" id="kind-l">Kind</span><div class="h-ser__kinds" role="radiogroup" aria-labelledby="kind-l">${kinds}</div></div>
<div class="h-ser__two">
<div class="h-fld"><span class="h-fld__l">Stack limit</span><div class="h-ser__stk">${input(String(S.stack), "Stack limit", { cls: "h-ser__n" })}<span class="h-fld__h">Beyond ${S.stack} open, no more are placed and the series shows as at risk.</span></div></div>
<div class="h-fld"><span class="h-fld__l">Ends</span><div class="h-ser__end">${tabs([{ label: "Never" }, { label: "On a date", selected: true }], { label: "Ends" })}${input(S.end, "End date", { cls: "h-ser__d" })}</div></div>
</div>
<div class="h-ser__pause">${sw(S.paused, "Pause series", { visible: true })}<span class="h-fld__h">Creates no new occurrences. Open ones stay as they are.</span></div>
</div>
<footer class="h-dlg__f"><span class="h-dlg__n">${esc(S.note)}</span><span class="h-grow"></span>${btn("Cancel", { v: "tertiary" })}${btn("Save series", { v: "primary" })}</footer>
</div></div>`;

  const behind = calendarScreen(ctx, { C, isSel: () => false, card: "" });
  return `<div class="h-behind" aria-hidden="true" inert>${behind}</div>${dlg}`;
}

// ============================================================== cal-dayoff (desktop)
// Day override menu (FR-029a) and a busy block editor with repeat and per-event buffers (FR-025).
export function calDayoffScreen(ctx) {
  const { data } = ctx;
  const D = data.calendarStates.dayoff;
  const { k, ic, select, input } = helpers(ctx);
  const { btn } = k;
  const C = clone(data.calendar);
  const den = C.days[4].items.find(i => i.title === "Dentist");
  den.start = "14:30"; den.end = "15:30";
  const B = D.busy;
  const early = toMin(D.menu.items.find(i => i.on).on);

  const dayHead = (d, html) => d.key !== "fri13" ? html : html.replace('<span class="h-cal-today">Today</span>', `<span class="h-cal-today">Today</span><button class="h-cal-dhm is-open" type="button" aria-haspopup="menu" aria-expanded="true" aria-label="Hours for Fri 13">${ic("more", 16)}</button>`);
  const colExtra = d => {
    if (d.key === "fri13") return `<div class="h-cal-offhrs" style="top:${H(early)};bottom:0" role="img" aria-label="Stopping early today, at ${D.menu.items.find(i => i.on).on}"><span>${ic("moveTo", 12)}Stop early · ${D.menu.items.find(i => i.on).on}</span></div>`;
    if (d.key === "tue17") return `<div class="h-cal-buf" style="top:${H(toMin(den.start) - 20)};height:calc(var(--hh) * ${(20 / 60).toFixed(4)})" aria-hidden="true"></div><div class="h-cal-buf" style="top:${H(toMin(den.end))};height:calc(var(--hh) * ${(10 / 60).toFixed(4)})" aria-hidden="true"></div>`;
    return "";
  };

  const menu = `<div class="h-cal-menu popover" role="menu" aria-label="Hours for Fri 13"><div class="popover__dialog">
<p class="h-cal-menu__h">${esc(D.menu.title)}</p>
${D.menu.items.map(i => `${i.sep ? `<div class="h-lmenu__sep" role="separator"></div>` : ""}<button class="h-lmenu__row h-cal-menu__r ${i.on ? "is-on" : ""}" role="menuitem" type="button">${ic(i.icon, 16)}<span>${esc(i.label)}</span>${i.on ? `<span class="h-cal-menu__v h-num">${i.on}</span>` : ""}${i.more && !i.on ? ic("chevron", 14, 'class="ic h-cal-menu__c"') : ""}</button>`).join("")}
<p class="h-cal-menu__f">${esc(D.menu.foot)}</p></div></div>`;

  const card = `<section class="h-cal-sel h-cal-pop h-bz" role="dialog" aria-label="Edit busy block: ${esc(B.title)}">
<header class="h-cal-sel__h"><span class="h-cal-sel__ic h-bz__ic">${li("busy", 16)}</span><div class="h-cal-sel__tt"><p class="h-cal-sel__id">Busy block · work is kept out</p><h3 class="h-cal-sel__t">Edit busy block</h3></div>${btn("Close", { v: "ghost", only: true, icon: ic("x", 16), cls: "h-tiny" })}</header>
${field("Title", input(B.title, "Title"))}
<div class="h-bz__t3">${field("Day", select(B.day, "Day"))}${field("Start", input(B.start, "Start", { mono: true }))}${field("End", input(B.end, "End", { mono: true }))}</div>
${field("Repeat", select(B.repeat, "Repeat"))}
<div class="h-bz__buf"><p class="h-bz__bh">Buffers</p><div class="h-bz__b2">${field("Before", select(B.before, "Buffer before"))}${field("After", select(B.after, "Buffer after"))}</div><p class="h-fld__h">${esc(B.hint)}</p></div>
<footer class="h-bz__f">${btn("Delete", { v: "danger-soft", icon: ic("trash", 14) })}<span class="h-grow"></span>${btn("Cancel", { v: "tertiary" })}${btn("Save", { v: "primary" })}</footer>
</section>`;

  // Today's day view in the sidebar shows the same override: the hours after the early stop are struck out.
  const stop = D.menu.items.find(i => i.on).on;
  const side = { extra: d => d.today ? `<div class="h-cal-offhrs" style="top:calc(var(--hh) * ${((early - DAYSTART) / 60).toFixed(4)});bottom:0" role="img" aria-label="Stopping early today, at ${stop}"><span>${ic("moveTo", 12)}Stop early · ${stop}</span></div>` : "" };
  return calendarScreen(ctx, { C, noRisk: false, card, dayHead, colExtra, leftExtra: menu, side, isSel: (d, it) => d.key === "tue17" && it.title === "Dentist" });
}

// ============================================================== board-private (desktop)
export function boardPrivateScreen(ctx) {
  const { data } = ctx;
  const PB = data.calendarStates.privateBoard;
  const d2 = { ...data, todos: PB.todos, todoPerson: PB.people, todoCost: {}, scheduledDispatch: {}, closedRail: { label: "Closed", from: "done", count: 0, groups: [] },
    board: { ...data.board, name: PB.name, attentionBadge: 1, open: PB.open, blocked: PB.blocked, filters: ["Person: Anyone", "Label"], showSubTodos: false } };
  const c2 = { ...ctx, data: d2 };
  const b = boardParts(c2);
  const { k, ic } = helpers(ctx);
  const { btn, sw, chip, circle } = k;

  const header = `<header class="h-boardhead">
<div class="h-boardhead__t"><h1 class="h-h1"><button class="h-switcher" type="button" aria-haspopup="menu" aria-expanded="true" aria-label="Board: ${esc(PB.name)}. Switch board">${esc(PB.name)}${ic("chevdown", 20)}</button></h1>
<span class="h-priv" role="img" aria-label="Private board: only members can see it">${li("lock", 14)}<span>Private</span></span>
<p class="h-sub h-num">${PB.open} open · ${PB.blocked} blocked · ${PB.members.length} members</p></div>
<div class="h-pagehead__a"><span class="h-priv-sw">${sw(true, "Private", { visible: true })}</span>${btn("Members", { v: "tertiary", only: true, icon: ic("user", 16) })}${btn("New Todo", { v: "primary", icon: ic("plus", 16) })}</div>
</header>`;

  const row = (b2, { lock = false, cur = false, sub = "" } = {}) => `<button class="h-bsw__r ${cur ? "is-cur" : ""}" role="menuitemradio" aria-checked="${cur}" type="button"><span class="h-bsw__n">${esc(b2.name)}</span>${b2.prefix ? `<span class="h-id">${b2.prefix}</span>` : ""}${sub ? `<span class="h-bsw__s">${esc(sub)}</span>` : ""}${lock ? `<span class="h-priv h-priv--sm">${li("lock", 12)}<span>Private</span></span>` : ""}${cur ? ic("check", 16) : ""}</button>`;
  const sw1 = `<div class="h-bsw popover" role="menu" aria-label="Boards"><div class="popover__dialog">
<p class="h-bsw__h">Your personal board</p>
${row(PB.boards.personal, { lock: true, sub: PB.boards.personal.note })}
<div class="h-lmenu__sep" role="separator"></div>
<p class="h-bsw__h">Boards</p>
${PB.boards.all.map(x => row(x)).join("")}${PB.boards.shared.map(x => row(x)).join("")}
<p class="h-bsw__h">Yours</p>
${PB.boards.mine.map(x => row(x, { lock: true, cur: x.current })).join("")}
<div class="h-lmenu__sep" role="separator"></div>
<button class="h-bsw__r h-bsw__new" role="menuitem" type="button">${ic("plus", 16)}<span class="h-bsw__n">New board</span><span class="h-bsw__s">Private by default</span></button>
</div></div>`;

  const cf = PB.confirm;
  const conf = `<div class="h-bconf popover" role="alertdialog" aria-labelledby="bconf-t" aria-describedby="bconf-b"><div class="popover__dialog">
<p class="h-bconf__t" id="bconf-t"><span class="h-bconf__ic">${ic("alert", 16)}</span>${esc(cf.title)}</p>
<p class="h-bconf__b" id="bconf-b">${esc(cf.body)}</p>
<div class="h-bconf__a">${btn(cf.keep, { v: "secondary", icon: li("lock", 14) })}${btn(cf.go, { v: "danger-soft" })}</div>
</div></div>`;

  const body1 = `<div class="h-page h-page--board h-intab h-pboard">${header}${b.filters}${b.board}${sw1}${conf}</div>`;
  void chip; void circle;
  return shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1 });
}

// ============================================================== phone: the daily home, drawn scrolled to the lists
// Same screen as m-calendar (which opens at the top of the day); this one is scrolled to the end: At risk,
// Unscheduled, Repeating and View all, the way cal-risk is drawn scrolled to the At risk list on desktop.
export function mCalHomeScreen(ctx) {
  return mCalendarScreen(ctx, { scrollLists: true });
}

// ============================================================== phone: block action sheet
export function mCalSheetScreen(ctx) {
  const { data } = ctx;
  const P = data.calendarStates.phone.sheet;
  const { k, ic } = helpers(ctx);
  const { btn } = k;
  const stepBtn = (label, icon) => `<button class="h-step" type="button" aria-label="${label}">${icon}</button>`;
  const sheet = `<div class="h-sheetwrap"><div class="h-scrim" aria-hidden="true"></div>
<section class="h-sheet" role="dialog" aria-modal="true" aria-label="Block actions: ${esc(P.title)}">
<span class="h-sheet__grab" aria-hidden="true"></span>
<header class="h-sheet__h"><span class="h-sheet__ic">${ic("sparkle", 18)}</span><div class="h-sheet__tt"><p class="h-sheet__id"><span class="h-cal-id">${P.todo}</span> · ${esc(P.left)}</p><h2 class="h-sheet__t">${esc(P.title)}</h2><p class="h-sheet__w h-num">${esc(P.when)}</p></div></header>
<ul class="h-sheet__a">${P.actions.map(a => `<li><button class="h-sheet__r" type="button"><span class="h-sheet__ri">${ic(a.icon, 20)}</span><span class="h-sheet__rt"><strong>${esc(a.label)}</strong><span>${esc(a.hint)}</span></span></button></li>`).join("")}</ul>
<div class="h-sheet__mv"><h3 class="h-sheet__mh">${ic("moveTo", 16)}Move to</h3>
<div class="h-sheet__mr"><button class="button button--tertiary h-sheet__day" type="button" aria-haspopup="listbox" aria-label="Day: ${esc(P.move.day)}"><span>${esc(P.move.day)}</span>${ic("chevdown", 14)}</button>
<div class="h-sheet__time" role="group" aria-label="Start time, ${esc(P.move.step)}">${stepBtn("5 minutes earlier", li("minus", 18))}<output class="h-sheet__tv h-num">${P.move.start}</output>${stepBtn("5 minutes later", ic("plus", 18))}</div>
${btn("Move", { v: "primary", sm: false, cls: "h-sheet__go" })}</div></div>
</section></div>`;
  return mCalendarScreen(ctx, { overlay: sheet, cls: "h-mcal--sheet", scrollSel: true, isSel: (d, it) => it.todo === P.todo && it.start === "15:30" });
}

// ============================================================== phone: deadline warning
export function mCalRiskScreen(ctx) {
  const { data } = ctx;
  const R = data.calendarStates.risk;
  const { k, ic, stateChip } = helpers(ctx);
  const f = R.fixes.map(x => `<li><button class="h-mfix ${x.best ? "is-best" : ""}" type="button"><span class="h-fix__ic">${ic(x.icon, 20)}</span><span class="h-mfix__t"><span class="h-fix__l">${esc(x.label)}</span><span class="h-fix__e">${esc(x.effect)}${x.best ? ` · <b>Quickest</b>` : ""}</span></span>${ic("chevron", 16)}</button></li>`).join("");
  return `<div class="h-m h-mrisk">
<header class="h-mnav h-mnav--todo"><a class="h-mback" href="${ctx.href("m-calendar")}" aria-label="Back to Calendar">${ic("back", 22)}<span>Calendar</span></a><span class="h-mnav__id h-mono">${R.todo}</span>${k.btn("Open Todo", { v: "ghost", only: true, icon: ic("open", 20) })}${k.btn("More actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>
<main class="h-mrisk__main">
<a class="h-mrisk__list" href="${ctx.href("m-calendar")}" aria-label="At risk, 1 of ${R.atRisk.length}. Next: ${esc(R.atRisk[1].todo)} ${esc(R.atRisk[1].title)}. Back to the At risk list on Calendar">${ic("warn", 16)}<span class="h-mrisk__lt"><strong>At risk · 1 of ${R.atRisk.length}</strong><span>Next: <span class="h-cal-id">${esc(R.atRisk[1].todo)}</span> ${esc(R.atRisk[1].title)}</span></span>${ic("chevron", 16)}</a>
<div class="h-mrisk__head"><h1 class="h-mrisk__t">${esc(R.title)}</h1>
<div class="h-mrisk__chips">${stateChip("miss", { sm: false })}<span class="h-mrisk__dl">${ic("flag", 14)}<span>Deadline <strong>${esc(R.deadline)}</strong></span></span></div></div>
<section class="h-mrisk__card" aria-label="Why"><h2 class="h-rk__h">Why</h2>
<p class="h-rk__p"><strong>${R.left} of work left</strong> and only <strong>${R.free} free</strong> before the deadline.</p>
<div class="h-rk__bar" role="img" aria-label="${R.left} left: ${R.free} fits, ${R.short} does not"><i class="h-rk__fit" style="width:${(R.freeMin / R.leftMin * 100)}%"></i><i class="h-rk__gap"></i></div>
<ul class="h-rk__lg"><li><i class="h-rk__sw h-rk__sw--fit" aria-hidden="true"></i>Fits ${R.free}</li><li><i class="h-rk__sw h-rk__sw--gap" aria-hidden="true"></i>Short by ${R.short}</li></ul></section>
<section class="h-mrisk__fx" aria-label="Quick fixes"><h2 class="h-rk__h">Quick fixes</h2><ul class="h-mrisk__fl">${f}</ul><p class="h-rk__n">Choosing one applies it and plans again.</p></section>
<section class="h-mrisk__card" aria-label="What took the time"><h2 class="h-rk__h">What took the time</h2>
<ul class="h-rk__took">${R.took.map(t => `<li><span class="h-rk__tk">${esc(t.what)}</span><b class="h-num">${t.amount}</b></li>`).join("")}</ul></section>
</main>
${k.tabBar("calendar")}
</div>`;
}

export const css = px(String.raw`
/* ============ calendar states: shared bits ============ */
.h-cal-left{position:relative}
.h-in{height:36px;min-width:0;background:var(--surface)}
.h-fld{display:flex;flex-direction:column;gap:4px;min-width:0}
.h-fld__l{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);line-height:1rem}
.h-fld__h{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-cal-pop .h-fld .h-in,.h-cal-pop .h-fld .h-sel{width:100%;min-width:0;background:var(--surface-secondary)}
.h-statechip{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px 0 8px;border-radius:12px;font-size:var(--fs-xs);font-weight:600;white-space:nowrap}
.h-statechip--miss{background:var(--danger-soft);color:var(--danger-soft-foreground);border:1px solid color-mix(in oklab,var(--danger) 40%,transparent)}
.h-statechip--risk{background:var(--warning-soft);color:var(--warning-soft-foreground);border:1px solid color-mix(in oklab,var(--warning) 40%,transparent)}
.h-statechip.is-lg{height:32px;padding:0 14px 0 12px;font-size:.8125rem;border-radius:16px}
.h-cal-risk--miss{color:var(--danger-soft-foreground)}
.h-cal-b.is-miss{--bb:color-mix(in oklab,var(--danger) 70%,transparent);border-width:1.5px}
.h-cal-flag{display:inline-flex;align-items:center;gap:3px;font-weight:600;color:var(--accent-soft-foreground)}
.h-cal-flag .ic{flex:none}
.h-cal-flag,.h-cal-risk{white-space:nowrap}
.h-cal-b__row>.h-cal-flag,.h-cal-b__row>.h-cal-risk{flex:none;font-size:11px;line-height:1rem}
.h-cal-hard--miss{background:none;color:var(--danger-soft-foreground);padding:0}
.h-cal-flag--new{color:var(--success-soft-foreground)}
.h-cal-flag--skip{color:var(--ink-2)}
.h-cal-b__m .h-cal-flag{margin-right:4px}
.h-cal-b.is-moved{--bb:color-mix(in oklab,var(--accent) 80%,transparent);border-width:1.5px}
.h-cal-b.is-new{--bb:color-mix(in oklab,var(--success) 75%,transparent);border-width:1.5px}
.h-cal-b.is-skipped{--bf:var(--surface);--bb:color-mix(in oklab,var(--foreground) 25%,transparent);--bi:var(--ink-2);border-style:dashed}
.h-cal-b.is-skipped .h-cal-b__tt{color:var(--ink-2);text-decoration:line-through}
.h-cal-ec.is-skipped{border-style:dashed;border-color:color-mix(in oklab,var(--foreground) 30%,transparent);background:var(--surface);color:var(--ink-2)}
.h-cal-ec.is-skipped .h-cal-ec__t{color:var(--ink-2);text-decoration:line-through}
.h-cal-dlc.is-hard .h-cal-hard{margin-left:auto}
.h-cal-prop__n--warn{background:color-mix(in oklab,var(--danger) 78%,black);color:#fff}
.h-cal-sched--warn{background:var(--danger-soft)}
.h-cal-sched--warn .h-cal-sched__ic{color:var(--danger-soft-foreground)}
.h-cal-sched--warn .h-cal-sched__s,.h-cal-sched--warn .h-cal-prop__s{color:var(--foreground)}
.h-cal-sched--warn .h-cal-sched__sep{background:color-mix(in oklab,var(--danger) 25%,transparent)}
.h-cal-sched .button.is-open{background:var(--foreground);color:var(--background)}
.h-cal-sched .button--tertiary:not(.h-cal-run){background:none}

/* ============ cal-risk ============ */
.h-cal-dh.is-over .h-cal-cap__p{background:var(--danger)}
.h-cal-dh.is-over .h-cal-cap__bar{box-shadow:0 0 0 1.5px var(--danger)}
.h-cal-over{display:inline-flex;align-items:center;gap:3px;color:var(--danger-soft-foreground);font-weight:600}
.h-cal-notice{display:flex;align-items:center;gap:var(--s3);padding:6px var(--s2) 6px var(--s3);border-radius:var(--r-lg);background:var(--danger-soft);border:1px solid color-mix(in oklab,var(--danger) 30%,transparent);min-height:48px}
.h-cal-notice__ic{display:inline-flex;color:var(--danger-soft-foreground);flex:none}
.h-cal-notice__t{flex:1;min-width:0;font-size:var(--fs-xs);line-height:1rem;color:var(--foreground)}
.h-cal-notice__t strong{font-weight:600}
.h-cal-notice__b.button{--button-bg:var(--surface);background:var(--surface);flex:none}
.h-cal-left>.h-rk{left:auto;right:0;top:182px;width:372px;max-height:calc(100% - 190px);overflow:auto;gap:6px;padding:var(--s3) var(--s3) var(--s2)}
.h-rk__ic{background:var(--danger-soft) !important;color:var(--danger-soft-foreground) !important}
.h-rk__state{display:flex;align-items:center;gap:var(--s2);font-size:.8125rem}
.h-rk__cols{display:flex;flex-direction:column;gap:var(--s2)}
.h-rk__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);line-height:1rem;margin:0 0 4px}
.h-rk__why .h-rk__h:not(:first-child){margin-top:var(--s3)}
.h-rk__p{font-size:.8125rem;line-height:1.25rem}
.h-rk__bar{display:flex;height:10px;margin-top:var(--s2);border-radius:5px;overflow:hidden;background:var(--surface-secondary)}
.h-rk__fit{display:block;background:var(--accent)}
.h-rk__gap{display:block;flex:1;background:repeating-linear-gradient(135deg,color-mix(in oklab,var(--danger) 55%,var(--surface)) 0 3px,var(--surface) 3px 6px);border-left:2px solid var(--surface)}
.h-rk__lg{display:flex;gap:var(--s3);margin-top:6px;font-size:var(--fs-xs);line-height:1rem;font-weight:500}
.h-rk__lg li{display:flex;align-items:center;gap:6px}
.h-rk__sw{display:inline-block;width:12px;height:12px;border-radius:3px;flex:none}
.h-rk__sw--fit{background:var(--accent)}
.h-rk__sw--gap{background:repeating-linear-gradient(135deg,var(--danger) 0 2px,var(--surface) 2px 4px);border:1px solid var(--danger)}
.h-rk__took{display:flex;flex-direction:column;gap:6px}
.h-rk__took li{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s2)}
.h-rk__tk{display:flex;flex-direction:column;font-size:var(--fs-xs);line-height:1rem;font-weight:500;min-width:0}
.h-rk__tk span{font-weight:400;color:var(--ink-2)}
.h-rk__took b{font-size:var(--fs-xs);font-weight:600;line-height:1rem;white-space:nowrap}
.h-rk__fl{display:flex;flex-direction:column;gap:3px}
.h-rk__fix b,.h-fix__e b{font-weight:600;color:var(--accent-soft-foreground)}
.h-fix{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:38px;padding:2px var(--s2);border:1px solid var(--separator);border-radius:var(--r-md);background:var(--surface);font:inherit;text-align:left;color:var(--foreground);cursor:pointer}
.h-fix:hover{background:var(--hover)}
.h-fix.is-best{border-color:color-mix(in oklab,var(--accent) 55%,transparent);background:var(--accent-soft)}
.h-fix__ic{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:var(--r-sm);background:var(--surface-secondary);color:var(--ink-2);flex:none}
.h-fix.is-best .h-fix__ic{background:var(--surface);color:var(--accent-soft-foreground)}
.h-fix__t{display:flex;flex-direction:column;min-width:0}
.h-fix__l{display:flex;align-items:center;gap:6px;font-size:.8125rem;font-weight:600;line-height:1.125rem}
.h-fix__rec{display:inline-flex;align-items:center;height:16px;padding:0 6px;border-radius:8px;background:var(--accent);color:var(--accent-foreground);font-size:11px;font-weight:600;line-height:1}
.h-fix__e{font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-rk__n{margin-top:0;font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}

/* ============ cal-moved ============ */
.h-rev{position:absolute;right:0;top:46px;z-index:7;width:456px;max-height:calc(100% - 150px);display:flex;flex-direction:column;border-radius:var(--r-lg);background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow);border:1px solid color-mix(in oklab,var(--accent) 35%,transparent);overflow:hidden}
.h-rev__h{display:flex;align-items:flex-start;gap:var(--s2);padding:var(--s2) var(--s3) var(--s2) var(--s4)}
.h-rev__title{font-size:var(--fs-md);font-weight:600;line-height:1.375rem}
.h-rev__body{flex:1;min-height:0;overflow:auto;padding:0 var(--s4) var(--s2);display:flex;flex-direction:column;gap:var(--s2)}
.h-rev__gh{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);line-height:1rem;margin-bottom:4px}
.h-rev__gh .h-count{height:18px;min-width:18px;font-size:11px}
.h-rev__g ul{display:flex;flex-direction:column;gap:4px}
.h-rev__i{display:flex;flex-direction:column;gap:1px;padding:4px var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-rev__t{display:flex;align-items:center;gap:6px;font-size:.8125rem;font-weight:600;line-height:1.125rem;min-width:0}
.h-rev__n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.h-rev__c{flex:none;font-size:11px;font-weight:500;color:var(--ink-2)}
.h-rev__m{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-rev__m strong{color:var(--foreground);font-weight:600}
.h-rev__from{text-decoration:line-through}
.h-rev__gone{margin-left:auto;font-weight:600;color:var(--ink-2)}
.h-rev__w{font-size:var(--fs-xs);line-height:1rem;color:var(--foreground)}
.h-rev__w span{margin-right:6px;font-weight:600;color:var(--ink-2)}
.h-rev__run{padding:var(--s2) var(--s4) var(--s2);border-top:1px solid var(--separator)}
.h-rev__dl{display:flex;flex-direction:column;gap:2px;font-size:var(--fs-xs);line-height:1rem}
.h-rev__dl div{display:grid;grid-template-columns:104px minmax(0,1fr);gap:var(--s2)}
.h-rev__dl dt{color:var(--ink-2);font-weight:500}
.h-rev__dl dd{margin:0}
.h-rev__f{display:flex;align-items:center;gap:var(--s3);padding:var(--s2) var(--s3) var(--s2) var(--s4);border-top:1px solid var(--separator)}
.h-rev__fh{font-size:var(--fs-xs);color:var(--ink-2)}

/* ============ cal-google ============ */
.h-setmain__scroll>.h-gx{max-width:640px;display:flex;flex-direction:column;gap:var(--s2)}
.h-gx__conn{padding:var(--s3) var(--s4) var(--s4);gap:var(--s3);border:1px solid color-mix(in oklab,var(--danger) 35%,transparent)}
.h-gx__row{padding:0}
.h-gx__err{display:flex;gap:var(--s2);padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--danger-soft);color:var(--foreground)}
.h-gx__eic{color:var(--danger-soft-foreground);flex:none;margin-top:2px}
.h-gx__err p{display:flex;flex-direction:column;font-size:var(--fs-xs);line-height:1rem}
.h-gx__err strong{font-size:.8125rem;font-weight:600;line-height:1.25rem}
.h-gx__steps{display:flex;flex-direction:column;gap:var(--s3)}
.h-gx__s{display:flex;align-items:flex-start;gap:var(--s3)}
.h-gx__n{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:12px;background:var(--surface);font-size:var(--fs-xs);font-weight:700;flex:none;margin-top:1px}
.h-gx__b{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.h-gx__b h3{font-size:.8125rem;font-weight:600;line-height:1.25rem}
.h-gx__b p{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-gx__s>.button{flex:none}
.h-gx__paste{display:flex;gap:var(--s2);margin-top:var(--s2)}
.h-gx__in{flex:1;font-size:var(--fs-xs) !important}
.h-gx .h-sset__sub{padding-top:var(--s3)}
.h-gx__d{font-size:var(--fs-xs);color:var(--ink-2);padding:0 var(--s2);line-height:1rem}
.h-gx__seg .tabs__list-container{background:var(--surface)}
.h-gx__seg .tabs__tab{width:auto;padding:0 var(--s3)}
.h-gx__v{padding:1px 6px;border-radius:6px;background:var(--surface);font-weight:600}
.h-frow--add{justify-content:flex-start;gap:var(--s3)}
.h-sync-err{display:inline-flex;align-items:center;gap:6px;font-size:var(--fs-xs);font-weight:600;color:var(--danger-soft-foreground)}
.h-gx .h-frow{min-height:44px;padding-top:4px;padding-bottom:4px}

/* ============ cal-series (the shared dialog) ============ */
.h-ser__back{position:fixed;inset:0;z-index:20;align-items:center;justify-content:center;display:flex}
.h-dlg{display:flex;flex-direction:column;width:580px;max-height:calc(100vh - 64px);border-radius:var(--r-xl);background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow);overflow:hidden}
.h-dlg__h{display:flex;align-items:flex-start;gap:var(--s3);padding:var(--s4) var(--s4) var(--s3) var(--s5)}
.h-dlg__t{font-size:var(--fs-lg);font-weight:600;line-height:1.5rem}
.h-dlg__b{display:flex;flex-direction:column;gap:var(--s4);padding:var(--s2) var(--s5) var(--s4);overflow:auto}
.h-dlg__f{display:flex;align-items:center;gap:var(--s2);padding:var(--s3) var(--s5);border-top:1px solid var(--separator);background:var(--surface-secondary)}
.h-dlg__n{font-size:var(--fs-xs);color:var(--ink-2)}
.h-ser__rule,.h-ser__fix,.h-ser__stk,.h-ser__end{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap}
.h-ser__w{font-size:.8125rem;color:var(--ink-2)}
.h-ser__n{width:56px;text-align:center}
.h-ser__t{width:76px}
.h-ser__d{width:112px}
.h-ser__week{background:var(--surface-secondary)}
.h-dlg .h-in,.h-dlg .h-sel{background:var(--surface-secondary)}
.h-ser__end{flex-wrap:nowrap}
.h-ser__week .h-week__d{width:38px}
.h-ser__two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:var(--s4)}
.h-ser__two>.h-fld:only-child{grid-column:1 / -1}
.h-ser__stk{flex-wrap:nowrap;align-items:flex-start}
.h-ser__stk .h-fld__h{padding-top:2px}
.h-ser__kinds{display:grid;grid-template-columns:1fr 1fr;gap:var(--s3)}
.h-kind{display:flex;align-items:flex-start;gap:var(--s2);padding:var(--s3);border-radius:var(--r-md);border:1px solid var(--separator);background:var(--surface);cursor:pointer;min-width:0}
.h-kind.is-on{border:2px solid var(--accent);padding:calc(var(--s3) - 1px);background:var(--accent-soft)}
.h-kind:has(input:focus-visible){outline:2px solid var(--focus);outline-offset:2px}
.h-kind__r{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;border:1.5px solid var(--ink-2);flex:none;margin-top:1px;color:var(--accent-foreground)}
.h-kind.is-on .h-kind__r{background:var(--accent);border-color:var(--accent)}
.h-kind__t{display:flex;flex-direction:column;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-kind__t strong{font-size:.8125rem;line-height:1.25rem;color:var(--foreground);font-weight:600}
.h-ser__pause{display:flex;align-items:center;gap:var(--s3)}
.h-ser__end .tabs__list-container{background:var(--surface-secondary)}
.h-ser__end .tabs__tab{width:auto;padding:0 var(--s3)}

/* ============ cal-dayoff ============ */
.h-cal-dhm{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-left:2px;border:0;border-radius:var(--r-sm);background:none;color:var(--ink-2);cursor:pointer;align-self:center}
.h-cal-dhm.is-open{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-cal-offhrs{position:absolute;left:0;right:0;z-index:1;display:flex;align-items:flex-start;justify-content:center;padding-top:6px;background:repeating-linear-gradient(135deg,transparent 0 7px,color-mix(in oklab,var(--foreground) 9%,transparent) 7px 8px);border-top:2px solid color-mix(in oklab,var(--foreground) 35%,transparent)}
.h-cal-offhrs span{white-space:nowrap;display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:11px;background:var(--surface);font-size:11px;font-weight:600;color:var(--foreground)}
.h-cal-buf{position:absolute;left:4px;right:4px;z-index:0;border-radius:4px;border:1px dashed color-mix(in oklab,var(--foreground) 35%,transparent);background:repeating-linear-gradient(135deg,transparent 0 4px,color-mix(in oklab,var(--foreground) 10%,transparent) 4px 5px)}
.h-cal-menu{position:absolute;left:52px;top:118px;z-index:8;width:232px;color:var(--foreground)}
.h-cal-menu .popover__dialog{display:flex;flex-direction:column;gap:2px;padding:var(--s2)}
.h-cal-menu__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);padding:6px var(--s2) 4px;line-height:1rem}
.h-cal-menu__r{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:36px;padding:0 var(--s2);border:0;border-radius:var(--r-md);background:none;font:inherit;font-size:.8125rem;font-weight:500;text-align:left;color:var(--foreground);cursor:pointer}
.h-cal-menu__r:hover{background:var(--hover)}
.h-cal-menu__r.is-on{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-cal-menu__r>.ic{color:var(--ink-2);flex:none}
.h-cal-menu__r.is-on>.ic{color:var(--accent-soft-foreground)}
.h-cal-menu__r>span:first-of-type{flex:1}
.h-cal-menu__v{font-weight:600}
.h-cal-menu__f{font-size:11px;line-height:1rem;color:var(--ink-2);padding:6px var(--s2) 4px}
.h-bz{width:316px !important;gap:6px !important;padding:10px var(--s3) !important}
.h-bz .h-in,.h-bz .h-sel{height:30px;min-height:30px}
.h-bz .h-fld{gap:2px}
.h-bz__ic{background:var(--surface-secondary) !important;color:var(--ink-2) !important}
.h-bz__t3{display:grid;grid-template-columns:1.25fr 1fr 1fr;gap:6px}
.h-bz__buf{display:flex;flex-direction:column;gap:4px;padding:6px var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-bz__buf .h-fld .h-in,.h-bz__buf .h-fld .h-sel{background:var(--surface)}
.h-bz__bh{font-size:var(--fs-xs);font-weight:600;line-height:1rem}
.h-bz__b2{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.h-bz__f{display:flex;align-items:center;gap:6px}
.h-bz .h-sel{min-width:0}

/* ============ board-private ============ */
.h-pboard .h-boardhead__t{min-width:0;white-space:nowrap}
.h-pboard .h-h1{white-space:nowrap}
.h-pboard .h-sub{white-space:nowrap}
.h-priv{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px 0 8px;border-radius:12px;background:var(--default);color:var(--default-foreground);font-size:var(--fs-xs);font-weight:600;white-space:nowrap}
.h-priv--sm{height:20px;padding:0 8px 0 6px;font-size:11px;margin-left:auto}
.h-priv-sw{display:inline-flex;align-items:center;height:32px;padding:0 var(--s3);border-radius:16px;background:var(--surface-secondary)}
.h-pboard{position:relative}
.h-bsw{position:absolute;left:var(--s5);top:calc(var(--s3) + 44px);z-index:8;width:340px;color:var(--foreground)}
.h-bsw .popover__dialog{display:flex;flex-direction:column;gap:2px;padding:var(--s2)}
.h-bsw__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);padding:6px var(--s2) 2px;line-height:1rem}
.h-bsw__r{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:40px;padding:0 var(--s2);border:0;border-radius:var(--r-md);background:none;font:inherit;font-size:.8125rem;text-align:left;color:var(--foreground);cursor:pointer}
.h-bsw__r:hover{background:var(--hover)}
.h-bsw__r.is-cur{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-bsw__n{font-weight:600}
.h-bsw__s{font-size:var(--fs-xs);color:var(--ink-2);margin-left:auto}
.h-bsw__r.is-cur .h-bsw__s{color:var(--foreground)}
.h-bsw__r .h-priv{margin-left:auto}
.h-bsw__r .h-bsw__s+.h-priv{margin-left:var(--s2)}
.h-bsw__new>.ic{color:var(--ink-2)}
.h-bconf{position:absolute;right:var(--s5);top:calc(var(--s3) + 48px);z-index:8;width:340px;color:var(--foreground)}
.h-bconf .popover__dialog{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s4)}
.h-bconf__t{display:flex;align-items:flex-start;gap:var(--s2);font-size:.9375rem;font-weight:600;line-height:1.375rem}
.h-bconf__ic{display:inline-flex;color:var(--warning-soft-foreground);margin-top:3px;flex:none}
.h-bconf__b{font-size:.8125rem;line-height:1.25rem;color:var(--ink-2)}
.h-bconf__a{display:flex;gap:var(--s2);justify-content:flex-end;margin-top:var(--s1)}

/* ============ phone: block sheet and deadline warning ============ */
.h-mcal--sheet{position:relative}
.h-sheetwrap{position:absolute;left:0;right:0;top:0;bottom:56px;z-index:10;display:flex;flex-direction:column;justify-content:flex-end}
.h-scrim{position:absolute;inset:0;background:color-mix(in oklab,var(--foreground) 45%,transparent)}
.h-sheet{position:relative;display:flex;flex-direction:column;gap:var(--s2);padding:var(--s2) var(--s4) var(--s4);border-radius:var(--r-xl) var(--r-xl) 0 0;background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow)}
.h-sheet__grab{align-self:center;width:36px;height:5px;border-radius:3px;background:color-mix(in oklab,var(--foreground) 25%,transparent)}
.h-sheet__h{display:flex;align-items:flex-start;gap:var(--s3);padding:var(--s2) 0}
.h-sheet__ic{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:var(--r-md);background:var(--accent-soft);color:var(--accent-soft-foreground);flex:none}
.h-sheet__tt{min-width:0}
.h-sheet__id{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-sheet__t{font-size:var(--fs-lg);font-weight:600;line-height:1.5rem}
.h-sheet__w{font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-sheet__a{display:flex;flex-direction:column;border-radius:var(--r-lg);background:var(--surface-secondary);overflow:hidden}
.h-sheet__a li+li{border-top:1px solid var(--separator)}
.h-sheet__r{display:flex;align-items:center;gap:var(--s3);width:100%;min-height:56px;padding:6px var(--s3);border:0;background:none;font:inherit;text-align:left;color:var(--foreground);cursor:pointer}
.h-sheet__ri{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:var(--r-md);background:var(--surface);color:var(--accent-soft-foreground);flex:none}
.h-sheet__rt{display:flex;flex-direction:column;min-width:0;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-sheet__rt strong{font-size:var(--fs-md);line-height:1.375rem;color:var(--foreground);font-weight:600}
.h-sheet__mv{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-sheet__mh{display:flex;align-items:center;gap:var(--s2);font-size:.8125rem;font-weight:600;line-height:1.25rem}
.h-sheet__mh .ic{color:var(--ink-2)}
.h-sheet__mr{display:grid;grid-template-columns:auto 1fr;gap:var(--s2)}
.h-sheet__day.button{min-height:44px;gap:6px;padding:0 var(--s3);background:var(--surface)}
.h-sheet__time{display:flex;align-items:center;justify-content:space-between;min-height:44px;padding:0 2px;border-radius:22px;background:var(--surface)}
.h-step{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border:0;border-radius:22px;background:none;color:var(--accent-soft-foreground);cursor:pointer}
.h-sheet__tv{font-size:var(--fs-lg);font-weight:600}
.h-sheet__go.button{grid-column:1 / -1;min-height:44px;width:100%}
.h-mcal--sheet .h-mcal-tl{padding-bottom:0}

.h-mrisk{grid-template-rows:auto minmax(0,1fr) auto}
.h-mrisk__main{min-height:0;overflow:auto;display:flex;flex-direction:column;gap:var(--s3);padding:var(--s2) var(--s4) var(--s4)}
.h-mrisk__list{display:flex;align-items:center;gap:var(--s3);min-height:48px;padding:4px var(--s3);border-radius:var(--r-md);background:var(--warning-soft);color:var(--warning-soft-foreground)}
.h-mrisk__lt{display:flex;flex-direction:column;flex:1;min-width:0;font-size:var(--fs-xs);line-height:1rem;color:var(--foreground)}
.h-mrisk__lt strong{font-size:.8125rem;line-height:1.25rem;font-weight:600}
.h-mrisk__lt>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-mrisk__t{font-size:var(--fs-xl);font-weight:700;line-height:1.75rem;letter-spacing:-.015em}
.h-mrisk__chips{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2);margin-top:var(--s2)}
.h-mrisk__dl{display:inline-flex;align-items:center;gap:6px;min-height:32px;font-size:.8125rem;color:var(--ink-2)}
.h-mrisk__dl strong{color:var(--foreground);font-weight:600}
.h-mrisk__card{display:flex;flex-direction:column;padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-mrisk__card .h-rk__p{font-size:var(--fs-sm)}
.h-mrisk__card .h-rk__bar{background:var(--surface)}
.h-mrisk__card .h-rk__took{gap:var(--s2)}
.h-mrisk__card .h-rk__tk{font-size:.8125rem;line-height:1.125rem}
.h-mrisk__card .h-rk__took b{font-size:.8125rem}
.h-mrisk__fx .h-rk__h,.h-mrisk__card .h-rk__h{font-size:.8125rem}
.h-mrisk__fl{display:flex;flex-direction:column;gap:6px}
.h-mfix{display:flex;align-items:center;gap:var(--s3);width:100%;min-height:56px;padding:6px var(--s3);border:1px solid var(--separator);border-radius:var(--r-md);background:var(--surface);font:inherit;text-align:left;color:var(--foreground);cursor:pointer}
.h-mfix.is-best{border-color:color-mix(in oklab,var(--accent) 55%,transparent);background:var(--accent-soft)}
.h-mfix>.ic{color:var(--ink-2);flex:none}
.h-mfix .h-fix__ic{width:36px;height:36px}
.h-mfix__t{display:flex;flex-direction:column;flex:1;min-width:0}
.h-mfix .h-fix__l{font-size:var(--fs-sm);line-height:1.25rem}
.h-mfix .h-fix__e b{font-weight:600;color:var(--accent-soft-foreground)}
.h-mcal-sched .button--tertiary{background:none;--button-bg:transparent}
`);
