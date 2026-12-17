// The time grid both directions draw: 24 hours, scrolled to the working day, with the day heads and the dated strip fixed over it.
import { ic } from "./icons.mjs";
import { BOARDS, NOW, WORKDAY, freeMinutes } from "./data.mjs";

export const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
export const hm = m => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const len = m => `${m >= 60 ? Math.floor(m / 60) + "h" : ""}${m >= 60 && m % 60 ? " " : ""}${m % 60 ? (m % 60) + "m" : ""}`;
const pct = m => `${(m / 1440) * 100}%`;

/** Lanes for things that overlap, and how many each clump has. Two share the column and wrap; more are dealt like cards. */
function lanes(items) {
  const out = [];
  let clump = [], end = -1;
  const close = () => { const n = Math.max(0, ...clump.map(p => p.lane)) + 1; for (const p of clump) p.of = n; out.push(...clump); clump = []; };
  for (const it of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (it.kind === "block") { out.push({ it, lane: 0, of: 1 }); continue; }
    if (it.start >= end) close();
    const busy = new Set(clump.filter(p => p.it.end > it.start).map(p => p.lane));
    let lane = 0; while (busy.has(lane)) lane += 1;
    clump.push({ it, lane }); end = Math.max(end, it.end);
  }
  close();
  return out;
}
const across = (lane, of) => of === 1 ? "left:2px;right:3px" : of === 2 ? (lane ? "left:calc(51% + 1px);right:3px" : "left:2px;right:calc(49% + 1px)") : `left:calc(${lane * 26}% + 2px);right:3px`;

const KIND_WORDS = { work: "Todo", event: "Google event", fixed: "Fixed event", off: "Unavailable", block: "Blocked time", preview: "Upcoming repeat, not a Todo yet" };

/** One thing on the grid. The title comes first: when there is room for one more line, a title that wraps takes it before the time does. */
export function eventCard(it, { pph, lane = 0, of = 1, dir, selected = false, roomy = false, today = false, phone = false }) {
  const LINE = phone ? 18 : 16, PAD = phone ? 12 : 6;
  const px = ((it.end - it.start) / 60) * pph, h = px < 20 ? Math.max(14, px) : px - 2;
  const name = [it.title, KIND_WORDS[it.kind], BOARDS[it.board], `${hm(it.start)} to ${hm(it.end)}`, it.note, it.risk && "will miss its deadline", it.done && "done"].filter(Boolean).join(", ");
  const size = `top:calc(${pct(it.start)} + 1px);height:${h}px;${across(lane, of)}`;
  if (it.kind === "block") return `<button type="button" class="ev ev--block${selected ? " is-picked" : ""}" style="${size};left:0;right:0" aria-label="${esc(name)}"><span class="ev__note" style="-webkit-line-clamp:${Math.max(1, Math.floor((h - 8) / 14))}">${esc(it.note || "Blocked")}</span></button>`;
  const tiny = h < PAD + LINE * 2 - (phone ? 0 : 6), short = h < 54, nowRows = it.now && dir.nowCard ? 2 : 0;
  const narrow = dir.daylight && !roomy;
  const perLine = of > 1 ? 9 : roomy ? 34 : narrow ? 12 : 17, fits = Math.max(1, Math.floor((h - PAD) / LINE) - nowRows);
  const wants = Math.ceil((it.title.length + (it.risk || it.pinned || it.done ? 3 : 0)) / perLine);
  const withMeta = !tiny && of === 1 && fits > Math.min(wants, fits - (wants <= 1 ? 1 : 0));
  const lines = tiny ? 1 : Math.max(1, fits - (withMeta ? 1 : 0));
  const meta = [`${hm(it.start)}–${hm(it.end)}`, roomy && it.todo, !narrow && it.chunk, !narrow && it.guess].filter(Boolean).join(" · ");
  const mark = it.done ? "Check" : it.risk ? "TriangleAlert" : it.pinned ? "Pin" : it.repeat && it.kind !== "off" ? "Repeat" : "";
  const cls = ["ev", `ev--${it.kind}`, it.board && `b-${it.board}`, tiny && "is-tiny", h < 20 && "is-thin", short && "is-short", of === 2 && "is-half", it.done && "is-done", it.now && "is-now", today && it.end <= NOW && "is-past", it.risk && "is-risk", selected && "is-picked", of > 2 && lane && "is-over"].filter(Boolean).join(" ");
  const left = nowRows ? `<span class="ev__left"><i style="width:${Math.round(((NOW - it.start) / (it.end - it.start)) * 100)}%"></i></span><span class="ev__meta">${len(it.end - NOW)} left</span>` : "";
  return `<button type="button" class="${cls}" style="${size}" aria-label="${esc(name)}"><span class="ev__t" style="-webkit-line-clamp:${lines}">${mark ? ic(mark, 12) : ""}${esc(it.title)}${tiny && roomy ? `<span class="ev__at">${hm(it.start)}</span>` : ""}</span>${withMeta ? `<span class="ev__meta">${esc(meta)}</span>` : ""}${left}</button>`;
}

const ghost = g => `<div class="ghost" style="top:${pct(g.start)};height:${pct(g.end - g.start)}"><span>${hm(g.start)} – ${hm(g.end)}</span></div>`;

function column(day, o) {
  const closed = day.closed ? [[0, 1440]] : [[0, WORKDAY[0]], [WORKDAY[1], 1440]];
  const items = day.items.filter(i => !(o.noRepeats && i.repeat && i.kind !== "off"));
  return `<div class="col${day.today ? " is-today" : ""}${day.closed ? " is-closed" : ""}" data-day="${day.key}">
    ${o.dir.daylight ? "" : closed.map(([a, b]) => `<div class="shut" style="top:${pct(a)};height:${pct(b - a)}"></div>`).join("")}
    ${o.bare ? "" : lanes(items).map(({ it, lane, of }) => eventCard(it, { ...o, lane, of, today: day.today, roomy: o.alone || (day.today && o.dir.todayFr > 1), selected: o.picked === `${day.key}@${it.start}` })).join("")}
    ${o.ghost && o.ghost.day === day.key ? ghost(o.ghost) : ""}
    ${day.today ? `<div class="now" style="top:${pct(NOW)}" aria-hidden="true"></div>` : ""}</div>`;
}

function head(day, dir) {
  const free = day.closed ? 0 : freeMinutes(day), over = free < 0;
  const load = day.dayOff ? `<span class="hd__load">${ic("Moon", 12)}Off</span>` : day.closed ? "" : `<span class="hd__load${over ? " is-over" : free >= 60 ? " is-easy" : ""}">${over ? ic("TriangleAlert", 12) : ""}${len(Math.abs(free)) || "0m"} ${over ? "over" : "free"}</span>`;
  const name = dir.todayFr > 1 && day.today ? `<span class="hd__wd">Today</span>` : `<span class="hd__wd">${day.wd}</span>`;
  return `<button type="button" class="hd${day.today ? " is-today" : ""}" aria-label="${day.long} ${day.n} October, open the day">${name}<span class="hd__n">${day.n}</span>${load}</button>`;
}

/** What is due that day: what will be missed first, then by time. */
export const dueOn = day => [...day.deadlines].sort((a, b) => !!b.late - !!a.late || (a.time || "~").localeCompare(b.time || "~"));
/** The small mark beside a date: a flag for due, a triangle for will be missed. A dot is never a deadline. */
export const dueMark = state => state ? `<svg class="mark is-${state}" viewBox="0 0 10 10" aria-hidden="true"><path d="${state === "late" ? "M5 .8 9.8 9.4H.2z" : "M1.4.6h1.1v.5h6.3L7.2 3.6l1.6 2.5H2.5v3.5H1.4z"}"/></svg>` : "";
export const dueWords = state => ({ due: ", something is due", late: ", something is due and will be missed" })[state] || "";
const GROUPS = { due: { label: "Due", rows: 2, of: dueOn }, any: { label: "Any time", rows: 1, of: day => day.anytime } };
const chip = (d, kind, o, roomy) => {
  const tag = o.phone ? "span" : "button", at = kind === "due" && roomy && d.time ? `<em>${d.time}${d.late ? ", will miss" : ""}</em>` : "";
  const name = [d.title, kind === "due" ? `due${d.time ? " at " + d.time : ""}` : "any time", d.late && "will be missed", BOARDS[d.board], kind === "any" && !d.real && KIND_WORDS.preview].filter(Boolean).join(", ");
  return `<${tag} class="${kind} b-${d.board}${d.late ? " is-late" : ""}${d.real ? " is-real" : ""}"${o.phone ? "" : ` type="button" aria-label="${esc(name)}"`}>${ic(kind === "any" ? "Repeat" : d.late ? "TriangleAlert" : "Flag", o.phone ? 14 : 12)}<span>${esc(d.title)}</span>${at}</${tag}>`;
};
/** One labelled group over the hours. Each has a most it may show, then a count, so the hours never start lower than that. */
function group(kind, days, cols, o) {
  const { label, rows, of } = GROUPS[kind], tag = o.phone ? "span" : "div";
  if (!days.some(d => of(d).length)) return "";
  const cell = d => {
    const all = of(d), rest = all.length - rows, roomy = o.alone || (d.today && o.dir.todayFr > 1);
    const more = rest > 0 ? `<${o.phone ? "span" : "button"} class="more"${o.phone ? "" : ` type="button" aria-label="${rest} more on ${d.long}"`}>${roomy ? `${rest} more` : `+${rest}`}</${o.phone ? "span" : "button"}>` : "";
    const chips = all.slice(0, rows).map(x => chip(x, kind, o, roomy));
    if (more) chips.push(`<${tag} class="strip__r">${chips.pop()}${more}</${tag}>`);
    return `<${tag} class="strip__c">${chips.join("")}</${tag}>`;
  };
  return `<${tag} class="strip" style="${cols}"><span class="strip__l">${label}</span>${days.map(cell).join("")}</${tag}>`;
}
/** Due, then Any time: two rows, because a repeat with no hour is not a deadline. On a phone both are one target that opens the day's list. */
function strips(days, cols, o) {
  const inner = group("due", days, cols, o) + (o.noRepeats ? "" : group("any", days, cols, o));
  if (!inner) return "";
  return o.phone ? `<button type="button" class="strips" aria-haspopup="dialog" aria-label="${[days[0].deadlines.length && `${days[0].deadlines.length} due`, days[0].deadlines.some(d => d.late) && `${days[0].deadlines.filter(d => d.late).length} will be missed`, days[0].anytime.length && `${days[0].anytime.length} for any time`].filter(Boolean).join(", ")} on ${days[0].long}, show the list">${inner}</button>` : `<div class="strips">${inner}</div>`;
}

const gutter = o => `<div class="gut">${Array.from({ length: 24 }, (_, h) => h === 0 || Math.abs(h * 60 - NOW) < 24 && o.hasToday ? "" : `<span style="top:${pct(h * 60)}">${hm(h * 60)}</span>`).join("")}${o.hasToday ? `<span class="nowat" style="top:${pct(NOW)}">${hm(NOW)}</span>` : ""}</div>`;

/** days: the columns. from: the minute at the top of the window. pph: pixels an hour. */
export function timeGrid(days, { dir, pph = 56, from = 7 * 60 + 18, heads = true, gutterW = 52, ...o }) {
  const opts = { dir, pph, alone: days.length === 1, hasToday: days.some(d => d.today), ...o };
  const cols = `grid-template-columns:${gutterW}px ${days.map(d => d.today && days.length > 1 ? `minmax(0,${dir.todayFr}fr)` : "minmax(0,1fr)").join(" ")}`;
  return `<div class="cal${dir.daylight ? " cal--sky" : ""}">
    ${heads ? `<div class="heads" style="${cols}"><span></span>${days.map(d => head(d, dir)).join("")}</div>` : ""}
    ${o.bare ? "" : strips(days, cols, opts)}
    <div class="scroll" data-from="${Math.round((from / 60) * pph)}" tabindex="0" role="region" aria-label="Hours, midnight to midnight"><div class="hours" style="${cols};height:${24 * pph}px;--pph:${pph}px;--gut:${gutterW}px">${gutter(opts)}${days.map(d => column(d, opts)).join("")}</div></div></div>`;
}
/** Puts each 24-hour grid at its opening hour: the working day or now. */
export const SCROLL = `<script>document.querySelectorAll("[data-from]").forEach(function(e){e.scrollTop=+e.dataset.from})</script>`;
