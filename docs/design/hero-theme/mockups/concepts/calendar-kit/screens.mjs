// Every calendar screen, drawn once and dressed by a direction (`dir`): { id, daylight, todayFr, nowCard, monthStyle }.
import { ic } from "./icons.mjs";
import { DAYS, UNSCHEDULED, BOARDS, MONTH_EXTRA, MONTH_OFF, MONTH_DUE, dueState, day } from "./data.mjs";
import { esc, hm, timeGrid, dueOn, dueMark, dueWords, SCROLL } from "./grid.mjs";
import { btn, tabs, CAL_TABS, CHAT_TABS, desktop, pane, chatPane, phone } from "./shell.mjs";

export const SCREEN_LABELS = {
  "cal-week": "Week", "cal-late": "Week, scrolled to the evening", "cal-wide": "Week on a wide screen", "cal-month": "Month", "cal-create": "Create menu on a dragged slot",
  "cal-form": "Fixed event, with the app's date picker", "cal-block": "Blocked time and its note", "cal-open": "A block, opened", "cal-status": "Scheduler status", "cal-lists": "Lists in the tab, Repeating empty",
  "cal-side": "Sidebar", "cal-side-late": "Sidebar, a day with a deadline that will be missed", "cal-side-none": "Sidebar, a day with nothing due", "cal-load": "Sidebar before its data arrives", "cal-drag": "View all dragged to a tab position", "cal-planned": "Planned, on a Todo and its card", "cal-unplanned": "Not scheduled, on a Todo and its card",
  "m-day": "Phone: day", "m-due": "Phone: everything due that day", "m-due-late": "Phone: that list, with a deadline that will be missed", "m-day-late": "Phone: a day with a deadline that will be missed", "m-day-none": "Phone: a day with nothing due", "m-month": "Phone: month", "m-create": "Phone: add",
};
export const SIZES = { "cal-wide": { width: 1920, height: 1080 } };

const WEEK = DAYS.slice(0, 7);
const seg = on => `<div class="seg" role="radiogroup" aria-label="Calendar view">${["Day", "Week", "Month"].map(v => `<button type="button" role="radio" aria-checked="${v === on}" class="${v === on ? "is-on" : ""}">${v}</button>`).join("")}</div>`;

function toolbar(title, year, { view = "Week", lists = false, status = "Up to date", open = false } = {}) {
  return `<header class="bar"><h1>${title} <span>${year}</span></h1>
    <div class="bar__nav">${btn("", { icon: "ChevronLeft", kind: "ghost", aria: `Earlier` })}${btn("Today")}${btn("", { icon: "ChevronRight", kind: "ghost", aria: "Later" })}</div>
    <span class="grow"></span>
    ${btn(status, { icon: open ? "RefreshCw" : "Check", kind: "quiet", cls: open ? "is-open" : "", attrs: `aria-haspopup="dialog" aria-expanded="${open}"` })}
    ${btn("", { icon: "ListTodo", kind: "ghost", cls: lists ? "is-open" : "", aria: "At risk, unscheduled and repeating", attrs: `aria-pressed="${lists}"` })}
    ${seg(view)}${btn("Add", { icon: "Plus", kind: "main" })}</header>`;
}

/* ── the sidebar ─────────────────────────────────────────────────────────── */

const monthCells = () => [["28s", 28, 1], ["29s", 29, 1], ["30s", 30, 1], ...Array.from({ length: 31 }, (_, i) => [String(i + 1), i + 1, 0]), ["1n", 1, 1]];
const entriesOf = key => { const d = day(key); return d ? d.items.filter(i => ["work", "event", "fixed"].includes(i.kind) && !i.repeat && !i.daily).map(i => ({ kind: i.kind, title: i.title, board: i.board, time: hm(i.start), start: i.start, end: i.end, done: i.done })) : (MONTH_EXTRA[key] || []).map(x => { const [h, m] = x.time.split(":").map(Number); return { ...x, start: h * 60 + m, end: h * 60 + m + 100 }; }); };
/** A Todo in several blocks is one line of a day in Month. */
const onceEach = list => list.filter((x, i) => list.findIndex(y => y.title === x.title) === i);
const WD = ["M", "T", "W", "T", "F", "S", "S"].map(d => `<span aria-hidden="true">${d}</span>`).join("");

const sideLists = ({ known = true } = {}) => `<div class="rows">${[["At risk", 1, "is-warn"], ["Unscheduled", 3, ""], ["Repeating", 3, ""]].map(([l, n, c]) => `<button type="button" class="row ${c}" aria-expanded="false">${ic("ChevronRight", 12)}<span>${l}</span><span class="grow"></span>${known ? `<b>${n}</b>` : ""}</button>`).join("")}</div>`;

const PULLED = 'data-pulled="true"';
/** Seven days from today, as on the phone. A flag means something is due; a red triangle, that it will be missed. */
const dayStrip = (picked = "6", known = true) => `<div class="days" role="group" aria-label="Day">${WEEK.map(d => { const due = known ? dueState(d.key) : "", on = d.key === picked; return `<button type="button" class="${on ? "is-on" : ""}${d.today ? " is-today" : ""}${d.closed ? " is-closed" : ""}" aria-pressed="${on}" aria-label="${d.long} ${d.n}${dueWords(due)}"><small>${d.wd}</small><b>${d.n}${dueMark(due)}</b></button>`; }).join("")}</div>`;
const STRIP_H = 64; // two rows of Due and one of Any time, in the sidebar
function sidebar(dir, { key = "6", bare = false, dragging = false } = {}) {
  const d = day(key), pph = dir.daylight ? 64 : 56, from = dir.daylight ? 7 * 60 + 18 : 9 * 60 - 12;
  const top = `<div class="side__top"><h2>Calendar</h2>${btn("View all", { icon: "CalendarDays", cls: dragging ? "is-dragged" : "", attrs: `draggable="true" ${dragging ? PULLED : ""}` })}${btn("", { icon: "Plus", aria: "Add to the calendar" })}</div>`;
  const dayRow = `<div class="side__day"><button type="button" aria-haspopup="dialog" aria-label="${d.long} ${d.n} October, choose a day"><b>${d.long} ${d.n} October</b>${ic("ChevronDown", 12)}</button><span class="grow"></span>${btn("", { icon: "ChevronLeft", kind: "ghost", cls: "bt--sm", aria: "Previous day" })}${btn("", { icon: "ChevronRight", kind: "ghost", cls: "bt--sm", aria: "Next day" })}</div>`;
  const lead = dir.daylight ? dayRow : dayRow + dayStrip(key, !bare);
  return `${top}${lead}${timeGrid([d], { dir, pph, heads: false, gutterW: 54, from: bare ? from - (STRIP_H / pph) * 60 : from, bare })}${sideLists({ known: !bare })}`;
}

/* ── what opens over the grid ────────────────────────────────────────────── */

// One list feeds this menu and the toolbar's Add menu. Add has one more: Repeating Todo.
const CREATE = [["ListChecks", "Todo", "Work to do, kept at this time"], ["CalendarDays", "Fixed event", "Something you go to"], ["Ban", "Block time", "Nothing is planned here, with a note if you like"], ["Clock", "Unavailable", "The same, and it can repeat"], ["Moon", "Days off", "The whole of Thursday, or longer"]];
const createMenu = cls => `<div class="pop ${cls}" role="menu" aria-label="Add at Thursday 8 October, 16:10 to 17:10"><p class="pop__h">Thu 8 Oct, 16:10 – 17:10</p>${CREATE.map(([i, l, h], n) => `<button type="button" role="menuitem" class="mi${n === 0 ? " is-hover" : ""}">${ic(i, 18)}<span><b>${l}</b><small>${h}</small></span></button>`).join("")}</div>`;

const field = (label, value, { icon, cls = "", open } = {}) => `<div class="fl ${cls}"><span class="fl__l">${label}</span><button type="button" class="in${open ? " is-open" : ""}" aria-haspopup="dialog" aria-expanded="${!!open}">${icon ? ic(icon, 14) : ""}<span>${value}</span><span class="grow"></span>${ic("ChevronDown", 12)}</button></div>`;
const text = (label, value, hint = "") => `<label class="fl"><span class="fl__l">${label}</span><input class="in" value="${esc(value)}">${hint ? `<small>${hint}</small>` : ""}</label>`;

const datePicker = cls => `<div class="pop dp ${cls}" role="dialog" aria-label="Choose a day"><div class="mini__h">${btn("", { icon: "ChevronLeft", kind: "ghost", cls: "bt--sm", aria: "Previous month" })}<b>October 2026</b>${btn("", { icon: "ChevronRight", kind: "ghost", cls: "bt--sm", aria: "Next month" })}</div>
  <div class="mini__g mini__wd">${WD}</div><div class="mini__g">${monthCells().map(([key, n, out]) => `<button type="button" aria-pressed="${key === "8"}" class="${out ? "is-out" : ""}${key === "6" ? " is-today" : ""}${key === "8" ? " is-picked" : ""}">${n}</button>`).join("")}</div></div>`;
const timeList = cls => `<div class="pop tl ${cls}" role="listbox" aria-label="End time">${["17:00", "17:15", "17:30", "17:45", "18:00", "18:15"].map(t => `<button type="button" role="option" aria-selected="${t === "18:00"}" class="${t === "18:00" ? "is-picked" : ""}"><span>${t}</span><small>${{ "17:00": "30m", "17:15": "45m", "17:30": "1h", "17:45": "1h 15m", "18:00": "1h 30m", "18:15": "1h 45m" }[t]}</small></button>`).join("")}</div>`;

const eventForm = cls => `<div class="pop form ${cls}" role="dialog" aria-label="New fixed event"><div class="form__h"><h2>New fixed event</h2>${btn("", { icon: "X", kind: "ghost", cls: "bt--sm", aria: "Close" })}</div>
  ${text("Title", "Open evening at the school")}
  ${field("Day", "Thu 8 Oct 2026", { icon: "Calendar", open: true })}
  <div class="form__2">${field("Start", "16:10")}${field("End", "17:10")}</div>${field("Repeat", "Does not repeat")}
  <div class="form__f"><span class="grow"></span>${btn("Cancel", { kind: "ghost" })}${btn("Save", { kind: "main" })}</div></div>`;

const blockEditor = cls => `<div class="pop form ${cls}" role="dialog" aria-label="Blocked time, Tuesday 6 October"><div class="form__h"><h2>Blocked time</h2>${btn("", { icon: "X", kind: "ghost", cls: "bt--sm", aria: "Close" })}</div>
  ${text("Note (optional)", "School play, back online after six", "Shown in the blocked time itself")}
  <div class="form__2">${field("Start", "16:30")}${field("End", "18:00", { open: true })}</div>
  <div class="form__f">${btn("Delete", { icon: "Trash2", kind: "danger" })}<span class="grow"></span>${btn("Save", { kind: "main" })}</div></div>`;

const swatch = b => `<b class="sw b-${b}" aria-hidden="true"></b>`;
const blockDetail = cls => `<div class="pop form ${cls}" role="dialog" aria-label="Write the onboarding guide"><div class="form__h"><h2>Write the onboarding guide</h2>${btn("", { icon: "X", kind: "ghost", cls: "bt--sm", aria: "Close" })}</div>
  <p class="whose">${swatch("studio")}<b>Studio</b><span>STU-28</span></p>
  <dl class="facts"><dt>Planned</dt><dd>Wed 7 Oct, 13:30 – 15:30</dd><dt>Part</dt><dd>3 of 4</dd><dt>Due</dt><dd>Wed 14 Oct</dd></dl>
  <div class="form__f">${btn("Mark done", { icon: "Check" })}${btn("Pin here", { icon: "Pin" })}<span class="grow"></span>${btn("Open Todo", { kind: "ghost" })}</div></div>`;

const statusPop = cls => `<div class="pop form ${cls}" role="dialog" aria-label="Scheduler"><div class="form__h"><h2>3 blocks moved at 10:38</h2>${btn("Undo", { icon: "RotateCcw", cls: "bt--sm" })}</div>
  <ul class="moves"><li><b class="dot b-support"></b><span>Rewrite the help macros<small>Tue 14:00 to Wed 15:45, a call was added</small></span></li><li><b class="dot b-personal"></b><span>Book the offsite trains<small>Tue 15:15 to Tue 15:45</small></span></li><li><b class="dot b-research"></b><span>Write up the pricing interviews<small>Wed 10:00 to Wed 09:30</small></span></li></ul>
  <dl class="facts"><dt>Next run</dt><dd>About 11:38</dd><dt>Google</dt><dd>Synced 10:37</dd></dl>
  <div class="form__f">${btn("Re-plan from now", { icon: "RefreshCw" })}<span class="grow"></span>${btn("History", { kind: "ghost" })}</div></div>`;

/* ── the lists, beside the grid ──────────────────────────────────────────── */

const key = () => `<section><h2>Boards</h2><ul class="key">${Object.entries(BOARDS).map(([b, name]) => `<li>${swatch(b)}${name}</li>`).join("")}</ul></section>`;
const listsPanel = dir => `<aside class="lists" aria-label="Lists">
  <section><h2>At risk</h2><div class="li"><b class="dot b-studio"></b><span>Prepare the quarterly report<small>Due Thu 8 Oct, 16:00. 1h more than fits before it</small></span></div>${btn("See fixes", { cls: "bt--sm" })}</section>
  <section><h2>Unscheduled <em>drag one onto the grid</em></h2>${UNSCHEDULED.map(u => `<div class="li li--drag">${ic("GripVertical", 14)}<b class="dot b-${u.board}"></b><span>${u.title}<small>${u.why}</small></span></div>`).join("")}</section>
  <section><h2>Repeating</h2><div class="none">${ic("Repeat", 22)}<p><b>Nothing repeats yet</b>A repeating Todo makes itself again each day, week or month and finds its own time here.</p>${btn("New repeating Todo", { icon: "Plus" })}</div></section>${dir.daylight ? "" : key()}</aside>`;

/* ── month ───────────────────────────────────────────────────────────────── */

const monthLine = (x, dir) => `<span class="ml ml--${x.kind} ${x.board ? "b-" + x.board : ""}${x.done ? " is-done" : ""}">${x.kind === "work" ? "" : `<i>${x.time}</i>`}<span>${esc(x.title)}</span></span>`;
function month(dir) {
  const cells = monthCells().map(([key, n, out]) => {
    const all = onceEach(entriesOf(key).sort((a, b) => a.start - b.start)), dueAll = MONTH_DUE[key] || [], due = dueAll.slice(0, 2), cap = 5 - due.length - (dir.daylight ? 1 : 0);
    const shown = all.slice(0, cap);
    const bar = dir.daylight ? `<span class="ml__day" aria-hidden="true">${all.map(x => `<i class="${x.kind === "work" ? "is-work" : ""}" style="left:${((x.start - 360) / 960) * 100}%;width:${((x.end - x.start) / 960) * 100}%"></i>`).join("")}</span>` : "";
    return `<button type="button" class="mc${out ? " is-out" : ""}${key === "6" ? " is-today" : ""}${MONTH_OFF.has(key) ? " is-off" : ""}" aria-label="${n}${out ? "" : " October"}, ${all.length} on the calendar${dueAll.map(x => `, ${x} is due${dueState(key) === "late" ? " and will be missed" : ""}`).join("")}"><span class="mc__h"><b>${n}</b>${MONTH_OFF.has(key) ? `<em>Day off</em>` : ""}${all.length + dueAll.length > shown.length + due.length ? `<em>${all.length + dueAll.length - shown.length - due.length} more</em>` : ""}</span>${bar}${due.map(x => `<span class="due${key === "8" ? " is-late" : ""}">${ic(key === "8" ? "TriangleAlert" : "Flag", 12)}<span>${x}</span></span>`).join("")}${shown.map(x => monthLine(x, dir)).join("")}</button>`;
  });
  return `<div class="month"><div class="month__wd">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(d => `<span>${d}</span>`).join("")}</div><div class="month__g">${cells.join("")}</div></div>`;
}

/* ── Planned, on a Todo and on its card ──────────────────────────────────── */

const card = (id, title, board, line, warn) => `<div class="card"><span class="card__id"><b class="dot b-${board}"></b>${id}</span><p>${title}</p><span class="card__p${warn ? " is-none" : ""}">${ic(warn ? "Ban" : "CalendarClock", 14)}${line}</span></div>`;
const prop = (l, v, cls = "") => `<div class="prop ${cls}"><span>${l}</span><b>${v}</b></div>`;
const board = `<div class="pane__b boardy"><header class="bar"><h1>Studio</h1></header><div class="lane"><h2>Ready <em>4</em></h2>
    ${card("STU-28", "Write the onboarding guide", "studio", "Planned today 10:30, and 2 more")}${card("STU-22", "Prepare the quarterly report", "studio", "Planned Thu 8 Oct 10:45, and 1 more")}
    ${card("STU-40", "Replace the office router", "studio", "Not scheduled: needs an estimate", true)}${card("STU-44", "Tidy the asset library", "studio", "Not scheduled: auto-schedule is off", true)}</div></div>`;
const todoPage = (id, title, body, comment, rail) => `<div class="split">${board}<div class="todo"><div class="todo__m"><p class="todo__id">${id} · Studio</p><h1>${title}</h1><p>${body}</p><h2>Comments</h2><p>${comment}</p></div><aside class="todo__r" aria-label="Properties">${rail}</aside></div></div>`;
const slot = (cls, d, span, tail = "") => `<li><button type="button" class="${cls}" aria-label="${d}, ${span}, open in the calendar"><span>${d}</span><b>${span}</b>${tail}</button></li>`;
const planned = () => todoPage("STU-28", "Write the onboarding guide", "New customers ask the same six questions in their first week. One guide, in the order they ask them, linked from the welcome email.", "The first two sections are drafted. Screenshots next, then a read-through with support.",
  `<section class="plan b-studio"><h2>Planned</h2><ol>${slot("is-done", "Mon 5 Oct", "13:30 – 14:30", ic("Check", 12))}${slot("is-now", "Today", "10:30 – 12:15", "<em>Now</em>")}${slot("", "Wed 7 Oct", "13:30 – 15:30")}${slot("", "Tue 13 Oct", "16:15 – 17:15")}</ol><div class="plan__f">${btn("Remove from calendar", { cls: "bt--sm" })}</div></section>
   <section><h2>Limits on when</h2>${prop("Start after", "None")}${prop("Due", "Wed 14 Oct")}</section><section><h2>Schedule</h2>${prop("Estimate", "5h 45m")}${prop("Done", "1h 10m")}${prop("Auto-schedule", "On")}</section>`);
const unplanned = () => todoPage("STU-44", "Tidy the asset library", "Old logos and screenshots turn up in search before the current ones. Archive everything from before the rebrand.", "No hurry on this one. It can wait until the release is out.",
  `<section class="plan"><h2>Planned</h2><p>${ic("Ban", 14)}Not scheduled: auto-schedule is off</p><div class="plan__f">${btn("Schedule it", { cls: "bt--sm" })}</div></section>
   <section><h2>Limits on when</h2>${prop("Start after", "Mon 19 Oct")}${prop("Due", "None")}</section><section><h2>Schedule</h2>${prop("Estimate", "2h")}${prop("Done", "0m")}${prop("Auto-schedule", "Off")}</section>`);

/* ── phone ───────────────────────────────────────────────────────────────── */

const phoneTop = (title, sub, view) => `<header class="ph__top"><div><h1>${title}</h1><p>${sub}</p></div><button type="button" class="bt bt--soft bt--44" aria-haspopup="menu" aria-label="View: ${view}"><span>${view}</span>${ic("ChevronDown", 12)}</button>${btn("", { icon: "Plus", kind: "main", cls: "bt--44", aria: "Add to the calendar" })}</header>`;
const phoneLists = () => `<div class="ph__lists">${[["At risk", 1, "is-warn"], ["Unscheduled", 3, ""], ["Repeating", 3, ""]].map(([l, n, c]) => `<button type="button" class="${c}">${l} <b>${n}</b></button>`).join("")}</div>`;
const phoneDay = (dir, key = "6") => { const d = day(key); return `${phoneTop(d.today ? "Today" : d.long, `${d.today ? d.long + " " : ""}${d.n} October, up to date`, "Day")}${dayStrip(key)}${timeGrid([d], { dir, pph: 88, phone: true, heads: false, gutterW: 55, from: 9 * 60 - 10 })}${phoneLists()}`; };
const phoneMonth = dir => `${phoneTop("October", "2026, up to date", "Month")}<div class="pm"><div class="mini__g mini__wd">${WD}</div><div class="pm__g">${monthCells().map(([key, n, out]) => { const all = entriesOf(key); return `<button type="button" class="${out ? "is-out" : ""}${key === "8" ? " is-picked" : ""}${key === "6" ? " is-today" : ""}" aria-label="${n}, ${all.length} on the calendar${dueWords(dueState(key))}"><b>${n}${dueMark(dueState(key))}</b><span>${all.slice(0, 4).map(x => `<i class="dot ${x.board ? "b-" + x.board : "is-ev"}"></i>`).join("")}</span></button>`; }).join("")}</div></div>
  <div class="pl"><h2>Thursday 8 October</h2><span class="due is-late">${ic("TriangleAlert", 14)}<span>Quarterly report</span><b>Due 16:00, will miss</b></span>${entriesOf("8").map(x => `<button type="button" class="pl__r"><i>${x.time}</i><b class="dot ${x.board ? "b-" + x.board : "is-ev"}"></b><span>${esc(x.title)}<small>${x.board ? BOARDS[x.board] : x.kind === "fixed" ? "Fixed event" : "Google"}</small></span></button>`).join("")}</div>`;
const phoneDue = key => { const d = day(key), row = (x, icon, line) => `<button type="button" class="mi${x.late ? " is-late" : ""}">${ic(icon, 20)}<span><b>${esc(x.title)}</b><small>${BOARDS[x.board]}${line}</small></span></button>`; return `<div class="scrim"></div><div class="sheet" role="dialog" aria-label="${d.long} ${d.n} October"><span class="sheet__g"></span><p class="pop__h">Due ${d.long} ${d.n} October</p>${dueOn(d).map(x => row(x, x.late ? "TriangleAlert" : "Flag", `, by ${x.time}${x.late ? ", will miss" : ""}. Planned ${x.planned}`)).join("")}<p class="pop__h">Any time that day</p>${d.anytime.map(x => row(x, "Repeat", ", every day")).join("")}</div>`; };
const phoneCreate = () => `<div class="scrim"></div><div class="sheet" role="dialog" aria-label="Add to the calendar"><span class="sheet__g"></span><p class="pop__h">Today, 18:00 – 18:30 <span class="grow"></span>${btn("Change", { cls: "bt--44" })}</p>${[...CREATE.map(([i, l, h]) => [i, l, h.replace("Thursday", "today")]), ["Repeat", "Repeating Todo", "Makes itself again each day, week or month"]].map(([i, l, h]) => `<button type="button" class="mi">${ic(i, 20)}<span><b>${l}</b><small>${h}</small></span></button>`).join("")}</div>`;

/* ── the set ─────────────────────────────────────────────────────────────── */

export function screensFor(dir) {
  const cal = (body, over = "", cls = "") => ctx => desktop({ href: ctx.href, sidebar: sidebar(dir), panes: pane(tabs(CAL_TABS), body + over, cls) }) + SCROLL;
  const full = (body, over = "") => ctx => desktop({ href: ctx.href, sidebar: "", panes: pane(tabs(CAL_TABS), body + over) }) + SCROLL;
  const week = (o = {}, bar = {}) => toolbar("6 – 12 October", "2026", bar) + timeGrid(WEEK, { dir, ...o });
  const beside = (o, strip, over = "") => ctx => desktop({ href: ctx.href, sidebar: sidebar(dir, o), panes: pane(strip, chatPane()), overlay: over }) + SCROLL;
  const todo = (name, body) => ctx => desktop({ href: ctx.href, active: "Todos", sidebar: "", panes: pane(tabs([{ icon: "ListChecks", name: "Todos" }, { icon: "ListChecks", name, on: true }, { icon: "Calendar", name: "Calendar" }]), body) });
  const phoneScreen = (body, over = "") => ctx => phone({ body, overlay: over, href: ctx.href }) + SCROLL;
  return {
    "cal-week": cal(week()),
    "cal-late": cal(week({ from: 13 * 60 + 20 })),
    "cal-wide": cal(toolbar("6 – 16 October", "2026") + timeGrid(DAYS, { dir })),
    "cal-month": cal(toolbar("October", "2026", { view: "Month" }) + month(dir)),
    "cal-create": cal(week({ ghost: { day: "8", start: 970, end: 1030 }, from: 8 * 60 + 45 }), createMenu("at-create")),
    "cal-form": cal(week({ ghost: { day: "8", start: 970, end: 1030 }, from: 8 * 60 + 45 }), eventForm("at-form") + datePicker("at-date")),
    "cal-block": cal(week({ picked: "6@990", from: 8 * 60 + 45 }), blockEditor("at-block") + timeList("at-time")),
    "cal-open": cal(week({ picked: "7@810", from: 8 * 60 + 45 }), blockDetail("at-open")),
    "cal-status": cal(week({}, { status: "3 moved", open: true }), statusPop("at-status")),
    "cal-lists": full(`<div class="with-lists"><div class="with-lists__c">${toolbar("6 – 12 October", "2026", { lists: true })}${timeGrid(WEEK, { dir, noRepeats: true })}</div>${listsPanel(dir)}</div>`),
    "cal-side": beside({}, tabs(CHAT_TABS)),
    "cal-side-late": beside({ key: "8" }, tabs(CHAT_TABS)),
    "cal-side-none": beside({ key: "10" }, tabs(CHAT_TABS)),
    "cal-load": beside({ bare: true }, tabs(CHAT_TABS)),
    "cal-drag": beside({ dragging: true }, tabs(CHAT_TABS, { mark: 1 }), `<div class="dragged" aria-hidden="true">${ic("Calendar", 14)}Calendar</div>`),
    "cal-planned": todo("STU-28 Onboarding guide", planned()),
    "cal-unplanned": todo("STU-44 Asset library", unplanned()),
    "m-day": phoneScreen(phoneDay(dir)),
    "m-due": phoneScreen(phoneDay(dir), phoneDue("6")),
    "m-due-late": phoneScreen(phoneDay(dir, "8"), phoneDue("8")),
    "m-day-late": phoneScreen(phoneDay(dir, "8")),
    "m-day-none": phoneScreen(phoneDay(dir, "10")),
    "m-month": phoneScreen(phoneMonth(dir)),
    "m-create": phoneScreen(phoneDay(dir), phoneCreate()),
  };
}
