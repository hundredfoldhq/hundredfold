import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";

// Hero · Advanced: the Memory page (spec 017-memory-stores, Story 3).
// Desktop: mem-*; phone: m-mem-*. Every field drawn is one the memory API answers with
// (contracts/memory-api.md). Sample data only. Nothing here is product code.

// ---------------------------------------------------------------- icons the shared set does not have
const ICONS = {
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5"/><path d="M5.5 9v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M10 13h4"/>',
  restore: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>',
};
function helpers(ctx) {
  const k = kit(ctx);
  const ic = (name, size = 16, extra = "") => ICONS[name]
    ? `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${ICONS[name]}</svg>`
    : k.ic(name, size, extra);
  const btn = (label, o = {}) => k.btn(label, { ...o, icon: o.icon ? ic(o.icon, o.only ? 18 : 16) : "" });
  return { k, ic, btn };
}

// Memory is an app page: it has a rail item (after Limits) on the pages that draw it.
const withRail = ctx => {
  const rail = ctx.data.railV4.filter(r => r.id !== "memory");
  const at = rail.findIndex(r => r.id === "limits") + 1;
  return { ...ctx, data: { ...ctx.data, railV4: [...rail.slice(0, at), { id: "memory", label: "Memory", screen: "mem-list" }, ...rail.slice(at)] } };
};

// ---------------------------------------------------------------- sample stores and entries
const STORES = [
  { id: "company", name: "Company", entries: 48 },
  { id: "platform", name: "Platform", entries: 126 },
  { id: "support", name: "Support", entries: 64 },
  { id: "research", name: "Research", entries: 31 },
  { id: "move", name: "Move planning", entries: 9, private: true, note: "Private" },
  { id: "personal", name: "Personal", entries: 17, private: true, note: "Only you" },
  { id: "events", name: "Events", entries: 6, closed: true, note: "No new entries" },
];
const storeBy = id => STORES.find(s => s.id === id);

const E = {
  export: { id: "export", store: "platform", kind: "Fact", text: "Nightly export: tenants with more than 40,000 shipments time out unless rows are streamed in pages of 500.", writer: "Kavya Nair", date: "9 Dec", strength: .96, project: "Exports", todo: "PLT-214", movedFrom: "company" },
  deploy: { id: "deploy", store: "platform", kind: "Fact", text: "Deploys go out from main after the smoke suite passes. Ask Tomas before a Friday deploy.", writer: "Tomas Reyes", date: "2 Dec", strength: 1, pinned: true },
  webhook: { id: "webhook", store: "platform", kind: "Fact", text: "The shipment webhook retries three times, ten minutes apart. Handlers must accept the same event twice.", writer: "Bram Holloway", date: "11 Dec", strength: .72, project: "Integrations", todo: "PLT-219" },
  repro: { id: "repro", store: "platform", kind: "Log", text: "Reproduced the export timeout with a 60,000-row fixture: 92 seconds before the change, 11 seconds after.", writer: "Kavya Nair", date: "28 Nov", strength: .41, project: "Exports", todo: "PLT-214.1" },
  staging: { id: "staging", store: "platform", kind: "Fact", text: "The staging database is reset every Monday at 06:00. Seed it again before testing audit reports.", writer: "Noor Haddad", date: "4 Oct", strength: .31, project: "Audit log", todo: "PLT-223" },
  proxy: { id: "proxy", store: "platform", kind: "Log", text: "Raised the proxy timeout to 120 seconds to try it. It hid the export problem and was reverted.", writer: "Kavya Nair", date: "25 Oct", strength: .09, project: "Exports", todo: "PLT-214" },
  downtime: { id: "downtime", store: "company", kind: "Fact", text: "Customers are told about planned downtime two working days ahead, by email.", writer: "Iris Vandermeer", date: "18 Nov", strength: 1, pinned: true },
  dates: { id: "dates", store: "company", kind: "Fact", text: "Write dates as 13 December, never 13/12, in anything a customer reads.", writer: "Sam Okafor", date: "6 Dec", strength: .88 },
  csv: { id: "csv", store: "support", kind: "Fact", text: "Answer invoice export requests with the CSV macro until the export page ships.", writer: "Lena Marsh", date: "12 Dec", strength: .8, project: "Macros", todo: "SUP-79" },
  phone: { id: "phone", store: "support", kind: "Fact", text: "Northwind Traders prefers a phone call to email for delivery problems.", writer: "Oskar Lindqvist", date: "1 Nov", strength: .55, project: "Macros", todo: "SUP-88" },
  lanes: { id: "lanes", store: "research", kind: "Fact", text: "Carrier lane data arrives a week late. Compare it with the previous week only.", writer: "Elio Bianchi", date: "22 Nov", strength: .63, project: "Route lanes", todo: "RSH-31" },
  depot: { id: "depot", store: "move", kind: "Fact", text: "The new depot lease is signed on 6 January. Nothing is announced before then.", writer: "Sam Okafor", date: "10 Dec", strength: .94 },
  dentist: { id: "dentist", store: "personal", kind: "Fact", text: "Dentist appointments are on Tuesday mornings, so keep them free.", writer: "Oskar Lindqvist", date: "12 Dec", strength: 1, deposited: true },
  updates: { id: "updates", store: "personal", kind: "Fact", text: "I prefer one short status update at the end of the day to several in the morning.", writer: "Sam Okafor", date: "5 Dec", strength: .9 },
  permit: { id: "permit", store: "personal", kind: "Log", text: "Renewed the parking permit. It next runs out in March.", writer: "Iris Vandermeer", date: "3 Oct", strength: .22, deposited: true },
  // archived
  rows: { id: "rows", store: "platform", kind: "Fact", text: "The export endpoint accepts at most 10,000 rows per request.", writer: "Bram Holloway", date: "20 Sep", archived: { at: "10 Dec", why: "by an agent" } },
  portal: { id: "portal", store: "research", kind: "Fact", text: "Upload carrier lane files through the old carrier portal.", writer: "Elio Bianchi", date: "2 Aug", archived: { at: "2 Dec", why: "faded, not used" } },
  friday: { id: "friday", store: "support", kind: "Fact", text: "The support phone line closes at 16:00 on Fridays.", writer: "Pia Castellanos", date: "14 Oct", archived: { at: "5 Dec", why: "by a person" } },
  code: { id: "code", store: "platform", kind: "Log", text: "Temporary access code for the staging dashboard: the one Tomas posted on 4 December.", writer: "Bram Holloway", date: "4 Dec", archived: { at: "4 Dec", why: "by a person" } },
};
const list = (...ids) => ids.map(i => E[i]);

// ---------------------------------------------------------------- strength, in words
// Strength is 1 when an agent last used, or someone edited or restored, the entry, and falls from there
// until the gateway archives it under 0.05. The words say which part of that fall an entry is in.
const WORDS = [
  { min: .5, n: 3, word: "Strong", say: "Used or changed recently." },
  { min: .15, n: 2, word: "Fading", say: "Not used for a while. It is archived if this goes on." },
  { min: 0, n: 1, word: "Nearly archived", say: "It will be archived soon unless an agent uses it, or you edit or pin it." },
];
const wordsFor = s => WORDS.find(w => s >= w.min);
const bars = n => `<span class="h-str__b h-str__b--${n}" aria-hidden="true"><i></i><i></i><i></i></span>`;

function stateMark(ctx, e) {
  const { ic } = helpers(ctx);
  if (e.archived) return `<span class="h-str h-str--arch">${ic("archive", 12)}<span>Archived ${e.archived.at}, ${e.archived.why}</span></span>`;
  if (e.pinned) return `<span class="h-str h-str--pin">${ic("pin", 12)}<span>Pinned</span></span>`;
  const w = wordsFor(e.strength);
  return `<span class="h-str h-str--${w.n}">${bars(w.n)}<span>${w.word}</span></span>`;
}
function storeTag(ctx, id) {
  const { ic } = helpers(ctx);
  const s = storeBy(id);
  return `<span class="h-mem-store ${s.private ? "is-private" : ""}">${s.private ? ic("lock", 11) : ""}<span>${esc(s.name)}</span></span>`;
}

// ---------------------------------------------------------------- entry rows
const mark = (text, q) => q ? esc(text).replace(new RegExp(`(${q})`, "ig"), '<mark class="h-hl">$1</mark>') : esc(text);
function row(ctx, e, { q = "", store = true, open = false, href = "#", unindexed = false } = {}) {
  const { ic } = helpers(ctx);
  const meta = [
    store ? storeTag(ctx, e.store) : "",
    `<span>${e.kind}</span>`,
    `<span>${e.deposited ? "Filed by " : ""}${esc(e.writer)}</span>`,
    e.project ? `<span class="h-mem-proj">${ic("folder", 12)}${esc(e.project)}</span>` : "",
    `<span class="h-num">${e.date}</span>`,
    stateMark(ctx, e),
    unindexed ? `<span class="h-str h-str--2">${ic("clock", 12)}<span>Not indexed yet</span></span>` : "",
  ].filter(Boolean).join("");
  return `<li class="h-mr ${open ? "is-open" : ""}"><a class="h-mr__main" href="${href}" ${open ? 'aria-current="true"' : ""}><span class="h-mr__t">${mark(e.text, q)}</span><span class="h-mr__m">${meta}</span></a></li>`;
}
const rows = (ctx, entries, o = {}) => `<ul class="h-mrows">${entries.map(e => row(ctx, e, { ...o, open: o.open === e.id, href: o.href ? ctx.href(o.href) : "#", unindexed: (o.unindexed || []).includes(e.id) })).join("")}</ul>`;

// ---------------------------------------------------------------- header pieces
const TABS = [["entries", "Entries", "mem-list"], ["pinned", "Pinned", "mem-pinned"], ["review", "Review", "mem-review"], ["archive", "Archive", "mem-archive"], ["activity", "Activity", "mem-activity"]];
function memTabs(ctx, active, { review = 6, mobile = false, member = false } = {}) {
  // A member's other sections are not drawn, so their tabs go nowhere rather than to the operator's pages.
  const to = (id, screen) => member
    ? (id === "entries" ? ctx.href(mobile ? "m-mem-member" : "mem-member") : "#")
    : ctx.href(mobile ? (screen === "mem-list" ? "m-mem" : "m-" + screen) : screen);
  return `<nav class="h-mem-tabs" aria-label="Memory sections">${TABS.map(([id, label, screen]) => `<a class="h-mem-tab ${id === active ? "is-on" : ""}" href="${to(id, screen)}" ${id === active ? 'aria-current="page"' : ""}><span>${label}</span>${id === "review" && review ? `<span class="h-count">${review}</span>` : ""}</a>`).join("")}</nav>`;
}
function storeButton(ctx, label, { open = false, lock = false } = {}) {
  const { ic } = helpers(ctx);
  return `<button class="button button--tertiary button--sm h-mem-storebtn" type="button" aria-haspopup="listbox" aria-expanded="${open}" aria-label="Store: ${esc(label)}. Switch store"><span class="h-filter__k">Store</span>${lock ? ic("lock", 14) : ""}<span class="h-filter__v">${esc(label)}</span>${ic("chevdown", 14)}</button>`;
}
function storeOptions(ctx, { current = "all", stores = STORES, allLabel = "All stores", roles = null } = {}) {
  const { ic } = helpers(ctx);
  const opt = (id, name, n, { note = "", lock = false, sub = "" } = {}) => `<li><button class="h-mem-opt ${id === current ? "is-on" : ""}" type="button" role="option" aria-selected="${id === current}"><span class="h-mem-opt__c">${id === current ? ic("check", 16) : ""}</span><span class="h-mem-opt__t"><span class="h-mem-opt__n">${lock ? ic("lock", 12) : ""}${esc(name)}</span>${sub ? `<span class="h-mem-opt__s">${esc(sub)}</span>` : ""}</span>${note ? `<span class="h-mem-opt__note">${esc(note)}</span>` : ""}<span class="h-mem-opt__num h-num">${n}</span></button></li>`;
  const total = stores.reduce((a, s) => a + s.entries, 0);
  return `<ul class="h-mem-opts" role="listbox" aria-label="Stores">${opt("all", allLabel, total)}${stores.map(s => opt(s.id, s.name, s.entries, { lock: s.private, note: roles ? roles[s.id] : s.note || "", sub: s.closed ? "Department archived" : "" })).join("")}</ul>`;
}

const FILTERS = { Kind: "Any", Writer: "Anyone", Written: "Any time", Strength: "Any", Project: "Any", "Todo or session": "Any" };
function filterButtons(ctx, set = {}, { open = "" } = {}) {
  const { ic } = helpers(ctx);
  return Object.entries({ ...FILTERS, ...set }).map(([k, v]) => `<button class="button button--tertiary button--sm h-filter ${set[k] ? "is-set" : ""}" type="button" aria-haspopup="dialog" aria-expanded="${open === k}"><span class="h-filter__k">${k}</span><span class="h-filter__v">${esc(v)}</span>${ic("chevdown", 14)}</button>`).join("");
}
// The list's own controls. With the details panel open there is no room for six filters, so they fold into one button.
function toolbar(ctx, { q = "", set = {}, sort = "Newest", folded = false, open = "", count = "" } = {}) {
  const { k, ic, btn } = helpers(ctx);
  const n = Object.keys(set).length;
  const sortBtn = `<button class="button button--tertiary button--sm h-filter" type="button" aria-haspopup="listbox"><span class="h-filter__k">Sort</span><span class="h-filter__v">${sort}</span>${ic("chevdown", 14)}</button>`;
  return `<div class="h-mem-tools" role="toolbar" aria-label="Search and filters">
<div class="h-mem-tools__s">${k.search("Search memory", { value: q, label: "Search memory", cls: "h-mem-search" })}${folded ? btn(n ? `Filters (${n})` : "Filters", { v: "tertiary", icon: "filter" }) : ""}${sortBtn}</div>
${folded ? "" : `<div class="h-mem-tools__f">${filterButtons(ctx, set, { open })}${n || q ? `<button class="h-link" type="button">Clear all</button>` : ""}</div>`}
${count ? `<p class="h-mem-count h-num" role="status">${count}</p>` : ""}
</div>`;
}
const more = (ctx, shown, total) => `<div class="h-mem-more"><span class="h-num">${shown} of ${total} shown</span>${helpers(ctx).btn("Load more", { v: "tertiary" })}</div>`;

function notice(ctx, { tone = "warning", icon = "warn", title, text }) {
  const { ic } = helpers(ctx);
  return `<div class="h-mem-note h-mem-note--${tone}" role="status">${ic(icon, 16)}<p><strong>${title}</strong> ${text}</p></div>`;
}
const degraded = ctx => notice(ctx, { title: "Word search only.", text: `The search server is not answering, so search matches words, not meaning. Changes are saved and indexed when it is back. 4 changes are waiting, the oldest for 12 minutes.` });
const privateNote = ctx => notice(ctx, { tone: "plain", icon: "lock", title: "Only you and your own agents can read this store.", text: "Other agents can file things here without seeing what is in it." });

function emptyState(ctx, { icon = "brain", title, text, action = "" }) {
  const { ic, btn } = helpers(ctx);
  return `<div class="h-mem-empty"><span class="h-mem-empty__ic">${ic(icon, 24)}</span><h2 class="h-h3">${title}</h2><p class="h-sub">${text}</p>${action ? btn(action, { v: "secondary" }) : ""}</div>`;
}
function skeleton(n) {
  const widths = [[96, 58, 44], [82, 0, 52], [91, 34, 40], [74, 0, 48], [88, 61, 46], [79, 0, 38]];
  return `<div aria-busy="true"><p class="h-mem-count" role="status">Loading entries…</p><ul class="h-mrows" aria-hidden="true">${widths.slice(0, n).map(([a, b, c]) => `<li class="h-mr h-mr--skel"><span class="skeleton" style="width:${a}%"></span>${b ? `<span class="skeleton" style="width:${b}%"></span>` : ""}<span class="skeleton h-skel--meta" style="width:${c}%"></span></li>`).join("")}</ul></div>`;
}

// ---------------------------------------------------------------- one entry: text, actions, strength, where from, history
const HISTORY = {
  export: [
    { who: "Kavya Nair", what: "edited the text", at: "12 Dec, 10:12", before: "… unless rows are streamed in pages of 1,000.", after: "… unless rows are streamed in pages of 500." },
    { who: "Sam Okafor", what: "moved it from Company to Platform", at: "10 Dec, 09:20" },
    { who: "Kavya Nair", what: "wrote it in Company", at: "9 Dec, 14:31" },
  ],
  // Only the member draws this one: it was first written in a store they cannot read, so they get the move
  // into Research with no name for the other store, and no line for the write.
  lanes: [{ who: "Elio Bianchi", what: "moved it to Research from another store", at: "24 Nov, 10:30" }],
  dentist: [{ who: "Oskar Lindqvist", what: "filed it in Personal", at: "12 Dec, 16:40", note: "Filed without reading the store." }],
  rows: [
    { who: "Bram Holloway", what: "archived it", at: "10 Dec, 09:02" },
    { who: "Bram Holloway", what: "wrote it in Platform", at: "20 Sep, 11:47" },
  ],
};
const historyList = id => `<ol class="h-mem-hist">${HISTORY[id].map(h => `<li><p class="h-mem-hist__h"><span><strong>${esc(h.who)}</strong> ${h.what}</span><span class="h-when">${h.at}</span></p>${h.before ? `<dl class="h-mem-diff"><div><dt>Before</dt><dd>${esc(h.before)}</dd></div><div><dt>After</dt><dd>${esc(h.after)}</dd></div></dl>` : ""}${h.note ? `<p class="h-mem-hist__n">${h.note}</p>` : ""}</li>`).join("")}</ol>`;

// sessionTitle, todoId and project are null when there is none or the viewer may not read it. Either way the row is left out.
const SESSION_TITLE = { export: "Nightly export", lanes: "Lane comparison", dentist: "Morning messages", rows: "Export limits" };
function provenance(ctx, e, { mobile = false, noSession = false } = {}) {
  const session = noSession ? null : SESSION_TITLE[e.id];
  const r = (k, v) => `<div class="h-mem-prop"><dt>${k}</dt><dd>${v}</dd></div>`;
  const link = (text, screen) => `<a class="h-link h-mem-link" href="${screen ? ctx.href(screen) : "#"}">${esc(text)}</a>`;
  return `<dl class="h-mem-props">${r("Written by", esc(e.writer))}${r("Written", e.date)}${session ? r("Session", link(session, mobile ? "m-chat" : "chat")) : ""}${e.todo ? r("Todo", link(e.todo, e.todo === "PLT-214" ? (mobile ? "m-todo" : "todo") : "")) : ""}${e.project ? r("Project", esc(e.project)) : ""}${r("Store", esc(storeBy(e.store).name))}${e.movedFrom ? r("First written in", esc(storeBy(e.movedFrom).name)) : ""}</dl>`;
}
function strengthBlock(ctx, e) {
  if (e.archived) return `<section class="h-mem-sec" aria-label="Strength"><h3 class="h-mem-sec__h">Archived</h3><p class="h-mem-say">${stateMark(ctx, e)}</p><p class="h-mem-say">Agents do not recall archived entries. Restoring brings it back with the same history, at full strength.</p></section>`;
  const w = wordsFor(e.strength);
  const used = e.id === "export" ? "Agents have used it 4 times, last on 12 Dec." : e.id === "lanes" ? "Agents have used it twice, last on 29 Nov." : "No agent has used it yet.";
  return `<section class="h-mem-sec" aria-label="Strength"><h3 class="h-mem-sec__h">Strength</h3><p class="h-mem-say">${stateMark(ctx, e)}<span>${e.pinned ? "It never fades or gets archived." : w.say}</span></p><p class="h-mem-say h-mem-say--q">${used} Reading it on this page does not count.</p></section>`;
}
const CAN_ALL = ["edit", "move", "archive", "pin"];
function actions(ctx, e, can, { mobile = false } = {}) {
  const { btn } = helpers(ctx);
  const A = {
    edit: () => btn("Edit", { v: "secondary", icon: "edit" }),
    move: () => btn("Move…", { v: "secondary", icon: "moveTo" }),
    archive: () => btn("Archive", { v: "secondary", icon: "archive" }),
    pin: () => btn(e.pinned ? "Unpin" : "Pin", { v: "secondary", icon: "pin" }),
    restore: () => btn("Restore", { v: "primary", icon: "restore" }),
    delete: () => btn("Delete for good…", { v: "danger-soft", icon: "trash" }),
  };
  return can.length ? `<div class="${mobile ? "h-mem-mactions" : "h-mem-actions"}" role="group" aria-label="Entry actions">${can.map(a => A[a]()).join("")}</div>` : "";
}
function chips(ctx, e) {
  const { ic } = helpers(ctx);
  return `<div class="h-mem-chips">${storeTag(ctx, e.store)}<span class="h-mem-kind">${e.kind}</span>${e.pinned ? `<span class="h-str h-str--pin">${ic("pin", 12)}<span>Pinned</span></span>` : ""}${e.archived ? `<span class="h-str h-str--arch">${ic("archive", 12)}<span>Archived</span></span>` : ""}</div>`;
}
const MINE = "Nightly export: tenants with more than 40,000 shipments (not rows) time out unless rows are streamed in pages of 500.";
const THEIRS = "Nightly export: tenants with more than 40,000 shipments time out unless rows are streamed in pages of 500. Run the large tenants after 02:00.";
function editor(ctx, e, { mobile = false, conflict = false } = {}) {
  const { k, ic, btn } = helpers(ctx);
  const value = conflict ? MINE : e.text;
  const field = `<div class="h-mem-fld"><label for="mem-text" class="h-mem-fld__l">${conflict ? "Your text" : "Text"}</label><textarea id="mem-text" class="textarea textarea--secondary h-mem-ta" rows="${mobile ? 6 : 5}" maxlength="4000">${esc(value)}</textarea><p class="h-mem-fld__h"><span>One fact per entry.</span><span class="h-num">${value.length} / 4,000</span></p></div>`;
  if (!conflict) return `<form class="h-mem-edit" onsubmit="return false">${field}<div class="h-mem-fld"><span class="h-mem-fld__l">Kind</span>${k.tabs([{ label: "Fact", selected: e.kind === "Fact" }, { label: "Log", selected: e.kind === "Log" }], { label: "Kind" })}<p class="h-mem-fld__h">A fact stays true. A log records what happened and fades faster.</p></div>
<div class="h-mem-edit__a">${btn("Cancel", { v: "tertiary" })}${btn("Save", { v: "primary" })}</div></form>`;
  return `<form class="h-mem-edit" onsubmit="return false">
<div class="h-mem-note h-mem-note--warning" role="alert">${ic("warn", 16)}<p><strong>This entry changed while you were editing.</strong> Sam Okafor saved it at 11:48. Your text is not saved yet.</p></div>
<div class="h-mem-fld"><span class="h-mem-fld__l">Saved now</span><p class="h-mem-current">${esc(THEIRS)}</p></div>
${field}
<div class="h-mem-edit__a">${btn("Discard mine", { v: "tertiary" })}${btn("Save mine instead", { v: "primary" })}</div></form>`;
}
// POST /entries: a person names the store. Only stores the viewer may write to are offered.
const ADD_STORES = ["company", "platform", "support", "research", "move", "personal"];
const ADD_MEMBER = ["support", "personal"];
const NEW_TEXT = "Carrier invoices arrive on the 2nd of the month. Match them before the 5th.";
const NEW_MEMBER = "Northwind Traders wants delivery updates before 09:00.";
function addForm(ctx, { stores = ADD_STORES, chosen = "platform", text = NEW_TEXT, mobile = false } = {}) {
  const { k, btn } = helpers(ctx);
  return `<form class="h-mem-edit" onsubmit="return false">
<div class="h-mem-fld"><span class="h-mem-fld__l">Store</span>${storeChoices(ctx, { chosen, stores, label: "Store" })}</div>
<div class="h-mem-fld"><label for="mem-new" class="h-mem-fld__l">Text</label><textarea id="mem-new" class="textarea textarea--secondary h-mem-ta" rows="${mobile ? 4 : 4}" maxlength="4000">${esc(text)}</textarea><p class="h-mem-fld__h"><span>One fact per entry.</span><span class="h-num">${text.length} / 4,000</span></p></div>
<div class="h-mem-fld"><span class="h-mem-fld__l">Kind</span>${k.tabs([{ label: "Fact", selected: true }, { label: "Log" }], { label: "Kind" })}<p class="h-mem-fld__h">A fact stays true. A log records what happened and fades faster.</p></div>
<div class="h-mem-edit__a">${btn("Cancel", { v: "tertiary" })}${btn("Add entry", { v: "primary" })}</div></form>`;
}
function addPanel(ctx, o = {}) {
  const { btn } = helpers(ctx);
  return `<aside class="h-mem-side" aria-label="New entry"><header class="h-mem-side__h"><h2 class="h-h3">New entry</h2><span class="h-grow"></span>${btn("Close", { v: "ghost", only: true, icon: "x" })}</header><div class="h-mem-side__b">${addForm(ctx, o)}</div></aside>`;
}
function detail(ctx, e, { mode = "view", can = CAN_ALL, readOnly = "", mobile = false, noSession = false } = {}) {
  const body = mode === "view" ? `<p class="h-mem-text">${esc(e.text)}</p>${mobile ? "" : actions(ctx, e, can)}${readOnly ? `<p class="h-mem-ro">${readOnly}</p>` : ""}` : editor(ctx, e, { mobile, conflict: mode === "conflict" });
  return `${chips(ctx, e)}${body}
${mode === "view" ? `${strengthBlock(ctx, e)}<section class="h-mem-sec" aria-label="Where it came from"><h3 class="h-mem-sec__h">Where it came from</h3>${provenance(ctx, e, { mobile, noSession })}</section><section class="h-mem-sec" aria-label="History"><h3 class="h-mem-sec__h">History</h3>${historyList(e.id)}</section>` : ""}`;
}
function sidePanel(ctx, e, o = {}) {
  const { btn } = helpers(ctx);
  return `<aside class="h-mem-side" aria-label="Entry details"><header class="h-mem-side__h"><h2 class="h-h3">${o.mode === "edit" || o.mode === "conflict" ? "Edit entry" : "Entry"}</h2><span class="h-grow"></span>${btn("Close details", { v: "ghost", only: true, icon: "x" })}</header><div class="h-mem-side__b">${detail(ctx, e, o)}</div></aside>`;
}

const addButton = ctx => helpers(ctx).btn("Add", { v: "primary", icon: "plus" });

// ---------------------------------------------------------------- the desktop page, inside the shared tab system
function pageHtml(ctx, { store = "All stores", lock = false, tab = "entries", tools = "", top = "", body, side = "", pop = "", switcherOpen = false, review = 6 }) {
  return `<div class="h-page h-intab h-mem">
<header class="h-mem-head"><h1 class="h-h1">Memory</h1>${storeButton(ctx, store, { lock, open: switcherOpen })}<span class="h-grow"></span>${tab === "entries" ? addButton(ctx) : ""}</header>
${memTabs(ctx, tab, { review })}
<div class="h-mem-body ${side ? "has-side" : ""}"><div class="h-mem-col">${top}${tools}<div class="h-mem-list">${body}</div></div>${side}</div>${pop}</div>`;
}
function desktop(c, o) {
  const ctx = withRail(c);
  return shell(ctx, { rail: "memory", a1: "memory", mem: true, focus: 1, label1: "Memory", body1: pageHtml(ctx, o) });
}
// A dialog over the page: the page behind is inert.
function dialog(behind, { title, id, body, footer, mobile = false }) {
  const inner = `<h2 class="h-h3" id="${id}">${title}</h2><div class="h-mem-dlg__b">${body}</div><footer class="h-mem-dlg__f">${footer}</footer>`;
  const over = mobile
    ? `<div class="h-mem-sheetwrap"><div class="h-mem-scrim" aria-hidden="true"></div><section class="h-mem-sheet" role="dialog" aria-modal="true" aria-labelledby="${id}"><span class="h-mem-grab" aria-hidden="true"></span><div class="h-mem-sheet__b h-mem-dlg--m">${inner}</div></section></div>`
    : `<div class="modal__backdrop modal__backdrop--opaque h-mem-back"><div class="h-mem-dlg" role="dialog" aria-modal="true" aria-labelledby="${id}">${inner}</div></div>`;
  return `<div class="h-behind" aria-hidden="true" inert>${behind}</div>${over}`;
}
const pop = (label, style, html) => `<div class="h-mem-pop popover" role="dialog" aria-label="${label}" style="${style}"><div class="popover__dialog">${html}</div></div>`;

const ALL = list("export", "csv", "dentist", "webhook", "depot", "dates", "lanes", "deploy", "phone");
const PLATFORM = list("export", "webhook", "deploy", "repro", "proxy", "staging");

// ---------------------------------------------------------------- list and search
function memListScreen(ctx) {
  return desktop(ctx, { store: "Platform", tools: toolbar(ctx), body: rows(ctx, PLATFORM, { store: false, href: "mem-entry" }) + more(ctx, 6, 126) });
}
function memAllScreen(ctx) {
  return desktop(ctx, { tools: toolbar(ctx, { q: "export", set: { Project: "Exports +1", Written: "Last 90 days" }, sort: "Best match", count: "4 matches in 2 stores" }), body: rows(ctx, list("export", "csv", "repro", "proxy"), { q: "export", href: "mem-entry" }) });
}
function memStoresScreen(ctx) {
  return desktop(ctx, { switcherOpen: true, tools: toolbar(ctx), body: rows(ctx, ALL, { href: "mem-entry" }) + more(ctx, 9, 301), pop: pop("Choose a store", "top:58px;left:112px;width:340px", storeOptions(ctx)) });
}
function memFilterStrengthScreen(ctx) {
  const { ic } = helpers(ctx);
  const opt = (label, hint, on, n) => `<li><button class="h-mem-opt ${on ? "is-on" : ""}" type="button" role="option" aria-selected="${on}"><span class="h-mem-opt__c">${on ? ic("check", 16) : ""}</span><span class="h-mem-opt__t"><span class="h-mem-opt__n">${n ? bars(n) : ""}${label}</span><span class="h-mem-opt__s">${hint}</span></span></button></li>`;
  const html = `<ul class="h-mem-opts" role="listbox" aria-label="Strength">${opt("Any", "Every live entry", false)}${opt("Strong", "Used or changed recently", false, 3)}${opt("Fading", "Not used for a while", true, 2)}${opt("Nearly archived", "Will be archived soon", false, 1)}</ul>`;
  return desktop(ctx, { store: "Platform", tools: toolbar(ctx, { set: { Strength: "Fading" }, open: "Strength", count: "2 entries" }), body: rows(ctx, list("repro", "staging"), { store: false, href: "mem-entry" }), pop: pop("Strength filter", "top:192px;left:330px;width:288px", html) });
}
const TICK = '<svg data-slot="checkbox-default-indicator--checkmark" viewBox="0 0 17 18" aria-hidden="true"><polyline fill="none" points="1 9 7 14 15 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function projectPicker(ctx) {
  const { k } = helpers(ctx);
  const group = (dept, items) => `<p class="h-mem-lbl">${dept}</p><ul>${items.map(([n, on]) => `<li><label class="h-mem-opt checkbox" data-selected="${on}"><input class="h-sr" type="checkbox" ${on ? "checked" : ""}><span class="checkbox__control"><span class="checkbox__indicator">${on ? TICK : ""}</span></span><span class="h-mem-opt__t">${n}</span></label></li>`).join("")}</ul>`;
  return `<div class="h-mem-find">${k.search("Search projects", { label: "Search projects" })}</div><div class="h-mem-scroll">${group("Platform", [["Integrations", false], ["Exports", true], ["Audit log", false]])}${group("Support", [["Macros", true]])}${group("Research", [["Route lanes", false]])}</div>`;
}
function memFilterProjectScreen(ctx) {
  return desktop(ctx, { tools: toolbar(ctx, { set: { Project: "Exports +1" }, open: "Project", count: "5 entries in 2 stores" }), body: rows(ctx, list("export", "csv", "phone", "repro", "proxy"), { href: "mem-entry" }), pop: pop("Project filter", "top:192px;left:420px;width:272px", projectPicker(ctx)) });
}

// ---------------------------------------------------------------- details, edit, conflict, move
const withPanel = (ctx, o = {}, p = {}) => ({ store: "Platform", tools: toolbar(ctx, { folded: true }), body: rows(ctx, PLATFORM, { store: false, open: "export", href: "mem-entry" }) + more(ctx, 6, 126), side: sidePanel(ctx, E.export, p), ...o });
function memEntryScreen(ctx) { return desktop(ctx, withPanel(ctx)); }
function memEditScreen(ctx) { return desktop(ctx, withPanel(ctx, {}, { mode: "edit" })); }
function memConflictScreen(ctx) { return desktop(ctx, withPanel(ctx, {}, { mode: "conflict" })); }
function storeChoices(ctx, { current, chosen, stores, label = "Move to" }) {
  const { ic } = helpers(ctx);
  return `<ul class="h-mem-choices" role="radiogroup" aria-label="${label}">${stores.map(id => { const s = storeBy(id), on = id === chosen, cur = id === current; return `<li><button class="h-mem-opt ${on ? "is-on" : ""}" type="button" role="radio" aria-checked="${on}" ${cur ? "disabled" : ""}><span class="h-mem-radio ${on ? "is-on" : ""}" aria-hidden="true"></span><span class="h-mem-opt__t"><span class="h-mem-opt__n">${s.private ? ic("lock", 12) : ""}${esc(s.name)}</span></span>${cur ? `<span class="h-mem-opt__note">It is here now</span>` : s.note ? `<span class="h-mem-opt__note">${s.note}</span>` : ""}</button></li>`; }).join("")}</ul>`;
}
const MOVABLE = ["company", "platform", "support", "research", "move", "personal"];
function moveDialog(ctx, behind, mobile = false) {
  const { btn } = helpers(ctx);
  return dialog(behind, { mobile, id: "mem-move-t", title: "Move entry", body: `<p class="h-sub">It keeps its history. Agents recall it from the new store from now on.</p>${storeChoices(ctx, { current: "platform", chosen: "company", stores: MOVABLE })}`, footer: `${btn("Cancel", { v: "tertiary" })}${btn("Move to Company", { v: "primary" })}` });
}
function memAddScreen(ctx) { return desktop(ctx, { store: "Platform", tools: toolbar(ctx, { folded: true }), body: rows(ctx, PLATFORM, { store: false, href: "mem-entry" }) + more(ctx, 6, 126), side: addPanel(ctx) }); }
function memMoveScreen(ctx) { return moveDialog(ctx, desktop(ctx, withPanel(ctx))); }

// ---------------------------------------------------------------- the private store, and moving out of it
const personalPage = (ctx, p = {}) => ({ store: "Personal", lock: true, top: privateNote(ctx), tools: toolbar(ctx, { folded: true }), body: rows(ctx, list("dentist", "updates", "permit"), { store: false, open: "dentist", href: "mem-private" }) + more(ctx, 3, 17), side: sidePanel(ctx, E.dentist), ...p });
function memPrivateScreen(ctx) { return desktop(ctx, personalPage(ctx)); }
function moveOutDialog(ctx, behind, mobile = false) {
  const { k, ic, btn } = helpers(ctx);
  // The confirm_move answer carries the readers' names and nothing else about them.
  const reader = (name, initials) => `<li><span class="h-circle h-circle--person" aria-hidden="true">${initials}</span><span class="h-mem-reader__n">${name}</span></li>`;
  return dialog(behind, { mobile, id: "mem-out-t", title: "Move this out of Personal?", body: `<p class="h-mem-quote">${esc(E.dentist.text)}</p>
<p class="h-mem-lead">In <strong>Support</strong>, these people will be able to read it:</p>
<ul class="h-mem-readers">${reader("Sam Okafor (you)", "SO")}${reader("Rory Bell", "RB")}${reader("Dana Whitfield", "DW")}</ul>
<p class="h-sub">Agents working on Support will recall it too. Nobody there sees that it came from your store, or what it said before.</p>`, footer: `${btn("Cancel", { v: "tertiary" })}${btn("Move and let them read it", { v: "primary" })}` });
}
function memMovePrivateScreen(ctx) { return moveOutDialog(ctx, desktop(ctx, personalPage(ctx))); }

// ---------------------------------------------------------------- Pinned, Archive, delete for good
const pinnedNote = `<p class="h-mem-count">Pinned entries never fade and are never archived. Only people can pin.</p>`;
function memPinnedScreen(ctx) {
  return desktop(ctx, { tab: "pinned", tools: toolbar(ctx), top: pinnedNote, body: rows(ctx, list("downtime", "deploy"), { href: "mem-entry" }) });
}
const ARCHIVED = list("rows", "code", "friday", "portal");
const archivePage = (ctx, open = "rows") => ({ tab: "archive", tools: toolbar(ctx, { folded: true, count: "23 archived entries" }), body: rows(ctx, ARCHIVED, { open, href: "mem-archive" }) + more(ctx, 4, 23), side: sidePanel(ctx, E.rows, { can: ["restore", "delete"] }) });
function memArchiveScreen(ctx) { return desktop(ctx, archivePage(ctx)); }
function deleteDialog(ctx, behind, mobile = false) {
  const { btn } = helpers(ctx);
  return dialog(behind, { mobile, id: "mem-del-t", title: "Delete this entry for good?", body: `<p class="h-mem-quote">${esc(E.rows.text)}</p>
<p>The entry, its history and any suggestions about it are deleted, and agents and search no longer find it. Activity keeps a line saying who deleted it and when.</p>
<p class="h-sub">The search server, backups and chats may still hold the old text. If it was a password or key, change it. <strong>This cannot be undone.</strong></p>`, footer: `${btn("Cancel", { v: "tertiary" })}${btn("Delete for good", { v: "danger", icon: "trash" })}` });
}
function memDeleteScreen(ctx) { return deleteDialog(ctx, desktop(ctx, archivePage(ctx))); }

// ---------------------------------------------------------------- Review
const SUGGESTIONS = [
  { kind: "move", on: true, from: "company", to: "support", text: "Refunds over £200 need a second approval from the support lead.", why: "Only Support sessions have used it.", source: "Gateway check" },
  { kind: "personal", on: true, from: "support", text: "Lena would rather not be called before 10:00.", why: "It names a person's preference.", source: "Gateway check" },
  { kind: "personal", on: true, from: "company", to: "personal", text: "Sam is away from 23 to 27 December and is not checking messages.", why: "It names a person's time off.", source: "Gateway check" },
  { kind: "move", on: false, from: "company", to: "platform", text: "The export job sits behind the export.streaming feature flag.", why: "Suggested when older memories were imported.", source: "Import" },
  { kind: "duplicate", on: false, from: "platform", text: "The shipment webhook retries 3 times with a 10 minute gap.", keep: E.webhook.text, why: "Filed twice.", source: "Gateway check" },
  { kind: "move", on: false, from: "platform", to: "research", text: "Carrier rate sheets are published on the first Monday of the month.", why: "It is about carriers, not the platform.", source: "Suggested through the API" },
];
const KIND = { move: ["moveTo", "Move"], personal: ["user", "Looks personal"], duplicate: ["copy", "Duplicate"] };
function suggestion(ctx, s, i, { menu = false, mobile = false } = {}) {
  const { k, ic, btn } = helpers(ctx);
  const head = `<span class="h-mem-sk">${ic(KIND[s.kind][0], 12)}<span>${KIND[s.kind][1]}</span></span>`;
  const nowhere = s.kind === "personal" && !s.to;
  const what = s.kind === "duplicate"
    ? `<p class="h-mem-sug__w">Archive the newer copy in ${storeTag(ctx, s.from)}</p>`
    : nowhere
    ? `<p class="h-mem-sug__w">${storeTag(ctx, s.from)}<span>No store suggested</span></p>`
    : `<p class="h-mem-sug__w"><span>${storeTag(ctx, s.from)}</span><span class="h-sr"> to </span>${ic("arrowRight", 14)}${storeTag(ctx, s.to)}</p>`;
  const body = s.kind === "duplicate"
    ? `<dl class="h-mem-diff"><div><dt>Stays</dt><dd>${esc(s.keep)}</dd></div><div><dt>Newer</dt><dd>${esc(s.text)}</dd></div></dl>`
    : `<p class="h-mem-sug__t">${esc(s.text)}</p>`;
  return `<li class="h-mem-sug ${s.on ? "is-on" : ""}"><label class="h-mem-pick"><input type="checkbox" ${s.on ? "checked" : ""} aria-label="Select suggestion ${i + 1}"></label>
<div class="h-mem-sug__b"><p class="h-mem-sug__h">${head}<span class="h-mem-sug__src">${s.source}</span></p>${s.failed ? `<p class="h-mem-sug__f">${ic("warn", 12)}<span>${s.failed}</span></p>` : ""}${body}${what}<p class="h-mem-sug__y">${s.why}</p>
<div class="h-mem-sug__a">${nowhere ? `${btn("Choose store", { v: "secondary", icon: "moveTo" })}${btn("Keep here", { v: "tertiary" })}` : `${btn("Accept", { v: "secondary", icon: "check" })}${s.kind === "duplicate" ? "" : btn("Change…", { v: "tertiary" })}${btn("Reject", { v: "tertiary", icon: "x" })}`}</div>${menu ? pop("Move to another store instead", mobile ? "left:0;top:100%;width:260px" : "left:88px;top:calc(100% + 4px);width:260px", `<p class="h-mem-lbl">Move to instead</p>${storeChoices(ctx, { current: s.from, chosen: "", stores: MOVABLE })}`) : ""}</div></li>`;
}
function reviewFilter(ctx, [all, move, personal, duplicate] = [6, 3, 2, 1]) {
  const { k } = helpers(ctx);
  return `<div class="h-mem-rf">${k.tabs([{ label: "All", count: all, selected: true }, { label: "Move", count: move }, { label: "Looks personal", count: personal }, { label: "Duplicate", count: duplicate }], { label: "Suggestion type" })}</div>`;
}
function bulkBar(ctx, { mobile = false } = {}) {
  const { btn } = helpers(ctx);
  return `<div class="h-mem-bulk" role="toolbar" aria-label="Selected suggestions"><label class="h-mem-pick"><input type="checkbox" class="h-mem-mixed" aria-checked="mixed" aria-label="Select all 6"></label><p class="h-mem-bulk__n" role="status"><strong class="h-num">3 selected</strong><span>Accept skips 1 with no store</span></p><span class="h-grow"></span>${btn("Accept", { v: "primary", icon: "check" })}${btn(mobile ? "Change…" : "Change destination…", { v: "secondary" })}${btn("Reject", { v: "secondary", icon: "x" })}</div>`;
}
function memReviewScreen(ctx) {
  return desktop(ctx, { tab: "review", review: 6, tools: reviewFilter(ctx) + bulkBar(ctx), body: `<ul class="h-mem-sugs">${SUGGESTIONS.map((s, i) => suggestion(ctx, s, i)).join("")}</ul>` });
}
function memReviewChangeScreen(ctx) {
  const after = `<div class="h-mem-note h-mem-note--warning" role="alert">${helpers(ctx).ic("warn", 16)}<p><strong>2 accepted, 1 not.</strong> The one not accepted is marked below. Look at it again before accepting it.</p></div>`;
  const changed = { ...SUGGESTIONS[3], on: false, failed: "Not accepted: edited after you opened this list", text: "The export job sits behind the export.streaming feature flag, which is now on by default." };
  const left = [changed, ...[1, 4, 5].map(i => ({ ...SUGGESTIONS[i], on: false }))];
  return desktop(ctx, { tab: "review", review: 4, tools: after + reviewFilter(ctx, [4, 2, 1, 1]), body: `<ul class="h-mem-sugs">${left.map((s, i) => suggestion(ctx, s, i, { menu: i === 0 })).join("")}</ul>` });
}

// After a bulk accept: the row with no suggested store was skipped, and the page says so.
const LEFT = [1, 3, 4, 5].map(i => ({ ...SUGGESTIONS[i], on: false }));
const skippedNote = ctx => notice(ctx, { tone: "plain", icon: "check", title: "2 accepted, 1 skipped.", text: "The one skipped has no suggested store. Choose one, or keep it here." });
const leftList = ctx => `<ul class="h-mem-sugs">${LEFT.map((s, i) => suggestion(ctx, s, i)).join("")}</ul>`;
function memReviewSkippedScreen(ctx) {
  return desktop(ctx, { tab: "review", review: 4, tools: skippedNote(ctx) + reviewFilter(ctx, [4, 2, 1, 1]), body: leftList(ctx) });
}

// ---------------------------------------------------------------- Activity
const ACT = {
  refused: ["alert", "Refused"], write: ["plus", "Wrote"], deposit: ["lock", "Filed"], edit: ["edit", "Edited"], archive: ["archive", "Archived"],
  move: ["moveTo", "Moved"], delete: ["trash", "Deleted"], restore: ["restore", "Restored"], pin: ["pin", "Pinned"],
};
const ACTIVITY = [
  { day: "Today", rows: [
    { a: "refused", at: "11:42", who: "Oskar Lindqvist", text: "tried to write to Company", why: "This session had read something private, so it can only save to that private store, not to Company.", where: "Session: Morning messages" },
    { a: "write", at: "11:30", who: "Kavya Nair", text: "wrote an entry in Platform", why: "Platform was chosen by the Todo's board.", where: "PLT-214", link: true },
    { a: "refused", at: "11:02", who: "Elio Bianchi", text: "tried to recall from another store", why: "That store is not available to this session.", where: "Session: Lane comparison" },
    { a: "deposit", at: "10:15", who: "Iris Vandermeer", text: "filed an entry in Personal", why: "Filed without reading the store.", link: true },
    { a: "edit", at: "09:58", who: "Kavya Nair", text: "edited an entry in Platform", before: "pages of 1,000", after: "pages of 500", link: true },
    { a: "refused", at: "09:40", who: "Bram Holloway", text: "tried to archive an entry in Support", why: "This session may read that entry but not change it.", where: "PLT-219", link: true },
  ] },
  { day: "Yesterday", rows: [
    { a: "archive", at: "18:00", who: "Hundredfold", text: "archived an entry in Research", why: "Faded: no agent had used it for a long time.", link: true },
    { a: "move", at: "16:21", who: "Sam Okafor", text: "moved an entry from Company to Support", link: true },
    { a: "delete", at: "14:05", who: "Sam Okafor", text: "deleted an entry in Platform for good" },
  ] },
];
function activityList(ctx, groups, { mobile = false } = {}) {
  const { ic } = helpers(ctx);
  return groups.map(g => `<section aria-label="${g.day}"><h2 class="h-mem-day">${g.day}</h2><ol class="h-mem-acts">${g.rows.map(r => `<li class="h-mem-act h-mem-act--${r.a}"><span class="h-mem-act__ic">${ic(ACT[r.a][0], 16)}</span><div class="h-mem-act__b">
<p class="h-mem-act__t">${r.a === "refused" ? `<span class="h-mem-refused">Refused</span> ` : ""}<strong>${r.who}</strong> ${r.text}</p>
${r.before ? `<p class="h-mem-act__y">“${r.before}” became “${r.after}”.</p>` : ""}${r.why ? `<p class="h-mem-act__y">${r.why}</p>` : ""}
${r.where || r.link ? `<p class="h-mem-act__w">${r.where ? `<span>${r.where}</span>` : ""}${r.link ? `<a class="h-link h-mem-link" href="${ctx.href(mobile ? "m-mem-entry" : "mem-entry")}">Open entry</a>` : ""}</p>` : ""}
</div><span class="h-when">${r.at}</span></li>`).join("")}</ol></section>`).join("");
}
function activityTools(ctx) {
  const { k, ic } = helpers(ctx);
  const f = (a, b) => `<button class="button button--tertiary button--sm h-filter" type="button" aria-haspopup="listbox"><span class="h-filter__k">${a}</span><span class="h-filter__v">${b}</span>${ic("chevdown", 14)}</button>`;
  return `<div class="h-mem-tools h-mem-tools--act" role="toolbar" aria-label="Activity filters">${k.tabs([{ label: "All", selected: true }, { label: "Refused" }], { label: "Show" })}${f("Action", "Any")}${f("Who", "Anyone")}<span class="h-mem-hint">Refused text is never recorded.</span></div>`;
}
function memActivityScreen(ctx) {
  return desktop(ctx, { tab: "activity", tools: activityTools(ctx), body: activityList(ctx, ACTIVITY) });
}

// ---------------------------------------------------------------- empty, no match, loading, backend down
const researchEmpty = { icon: "brain", title: "Nothing remembered in Research yet", text: "Agents write here as they work on Research Todos. You can add an entry yourself too.", action: "Add entry" };
function memEmptyScreen(ctx) {
  return desktop(ctx, { store: "Research", tools: toolbar(ctx), body: emptyState(ctx, researchEmpty), review: 0 });
}
const noMatch = { icon: "search", title: "No entries match", text: "Nothing in the stores you can read matches this search and these filters.", action: "Clear all" };
function memNoMatchScreen(ctx) {
  return desktop(ctx, { tools: toolbar(ctx, { q: "forklift", set: { Kind: "Log", Written: "Today" }, sort: "Best match", count: "0 matches" }), body: emptyState(ctx, noMatch) });
}
function memLoadingScreen(ctx) {
  return desktop(ctx, { tools: toolbar(ctx), body: skeleton(6), review: 0 });
}
function memDegradedScreen(ctx) {
  return desktop(ctx, { top: degraded(ctx), tools: toolbar(ctx, { q: "export", sort: "Best match", count: "4 matches by word" }), body: rows(ctx, list("export", "csv", "repro", "proxy"), { q: "export", href: "mem-entry", unindexed: ["export"] }) });
}

// ---------------------------------------------------------------- a board member: their boards' stores and their own
const MEMBER_STORES = [
  { id: "support", name: "Support", entries: 64 },
  { id: "research", name: "Research", entries: 31 },
  { id: "personal", name: "Personal", entries: 8, private: true },
];
const ROLES = { support: "Collaborator", research: "Viewer", personal: "Only you" };
const RORY = { id: "rory", store: "personal", kind: "Fact", text: "I work Tuesday to Friday. Hold anything that needs me until then.", writer: "Rory Bell", date: "2 Dec", strength: .76 };
const MEMBER = [E.csv, E.lanes, RORY, E.phone];
// The member app has no rail: one header with their boards, Calendar, Memory and their account
// (the product's member frame). Memory is a link beside Calendar; on a phone both are icons.
function memberFrame(ctx, active = "memory", { mobile = false } = {}) {
  const { k, ic } = helpers(ctx);
  const m = mobile ? "m-" : "";
  const pill = (label, icon, on, href) => `<a class="h-mf__pill h-mf__pill--ic ${on ? "is-on" : ""}" href="${href}" aria-label="${label}" ${on ? 'aria-current="page"' : ""}>${ic(icon, 16)}<span class="h-mf__l">${label}</span></a>`;
  const home = ctx.href(m + "mem-member-home");
  return `<header class="h-mf"><a class="h-mf__brand" href="${home}" aria-label="Your boards">${k.mark(26)}<span class="h-mf__l h-mf__word">${esc(ctx.data.brand.name)}</span></a>
<nav class="h-mf__boards" aria-label="Boards">${["Support", "Research"].map(b => `<a class="h-mf__pill" href="#">${b}</a>`).join("")}</nav>
${pill("Calendar", "calendar", false, "#")}${pill("Memory", "brain", active === "memory", ctx.href(m + "mem-member"))}<button class="h-mf__me" type="button" aria-label="Account: Rory Bell"><span class="h-circle h-circle--person" aria-hidden="true">RB</span></button></header>`;
}
function memberPage(ctx, { side = "", popover = "", open = "" } = {}) {
  const { ic } = helpers(ctx);
  return `<div class="h-mem-member">${memberFrame(ctx)}<main class="h-mem-member__p surface">
<div class="h-page h-intab h-mem h-mem--member"><a class="h-mem-up" href="${ctx.href("mem-member-home")}">${ic("back", 16)}<span>Your boards</span></a>
<header class="h-mem-head"><h1 class="h-h1">Memory</h1>${storeButton(ctx, "All your stores", { open: !!popover })}<span class="h-grow"></span>${addButton(ctx)}</header>
${memTabs(ctx, "entries", { review: 1, member: true })}
<div class="h-mem-body ${side ? "has-side" : ""}"><div class="h-mem-col">${toolbar(ctx, { folded: !!side })}<div class="h-mem-list">${rows(ctx, MEMBER, { href: "mem-member-entry", open })}${more(ctx, 4, 103)}</div></div>${side}</div>${popover}</div></main></div>`;
}
const BOARDS = [["Support", "Collaborator"], ["Research", "Viewer"]];
const boardList = ctx => `<ul class="h-mem-boards">${BOARDS.map(([n, r]) => `<li><a class="h-mem-board" href="#"><strong>${n}</strong><span>${r}</span>${helpers(ctx).ic("chevron", 16)}</a></li>`).join("")}</ul>`;
function memMemberHomeScreen(ctx) {
  return `<div class="h-mem-member">${memberFrame(ctx, "home")}<main class="h-mem-member__p surface"><div class="h-mem-home"><h1 class="h-h2">Your boards</h1>${boardList(ctx)}</div></main></div>`;
}
function memMemberScreen(ctx) {
  return memberPage(ctx, { popover: pop("Choose a store", "top:94px;left:132px;width:340px", storeOptions(ctx, { stores: MEMBER_STORES, allLabel: "All your stores", roles: ROLES })) });
}
const READ_ONLY = "You can read Research. Changing its entries needs the Collaborator role.";
// A member who cannot read the writing session gets no title back, so no session row.
function memMemberEntryScreen(ctx) {
  return memberPage(ctx, { open: "lanes", side: sidePanel(ctx, E.lanes, { can: [], readOnly: READ_ONLY, noSession: true }) });
}
function memMemberAddScreen(ctx) {
  return memberPage(ctx, { side: addPanel(ctx, { stores: ADD_MEMBER, chosen: "support", text: NEW_MEMBER }) });
}

// ================================================================ phone
function mPage(ctx, { store = "All stores", lock = false, tab = "entries", top = "", tools = true, q = "", set = {}, body, sheet = "", foot = "", member = false, review = 6, count = "" }) {
  const c = withRail(ctx);
  const { k, ic, btn } = helpers(c);
  const n = Object.keys(set).length;
  const toolRow = tools === true
    ? `<div class="h-mem-msearch">${k.search("Search memory", { value: q, label: "Search memory", cls: "h-mem-search" })}<button class="button button--tertiary h-mem-mfilter" type="button" aria-haspopup="dialog" aria-label="Filters${n ? `, ${n} set` : ""}">${ic("filter", 18)}${n ? `<span class="h-count">${n}</span>` : ""}</button>${tab === "entries" ? btn("Add", { v: "primary", icon: "plus", cls: "h-mem-madd" }) : ""}</div>`
    : tools || "";
  const applied = n ? `<div class="h-mem-applied" aria-label="Filters set">${Object.entries(set).map(([a, b]) => `<button class="h-mem-fchip" type="button" aria-label="Remove filter ${a}: ${esc(b)}"><span>${a}: <strong>${esc(b)}</strong></span>${ic("x", 14)}</button>`).join("")}</div>` : "";
  const bar = member ? "" : k.tabBar("more").replace(c.href("m-console"), c.href("m-mem-more"));
  return `<div class="h-m h-mem-m">
<header class="h-mem-mhead">${member ? `${memberFrame(c, "memory", { mobile: true })}<a class="h-mem-up h-mem-up--m" href="${c.href("m-mem-member-home")}">${ic("back", 18)}<span>Your boards</span></a>` : ""}<div class="h-mem-mtitle"><h1 class="h-mtitle">Memory</h1>${storeButton(c, store, { lock })}</div>${memTabs(c, tab, { mobile: true, review, member })}</header>
<main class="h-mem-mmain">${top}${toolRow}${applied}${count ? `<p class="h-mem-count h-num" role="status">${count}</p>` : ""}${body}</main>
<div class="h-mem-mfoot">${foot}${bar}</div>${sheet}
</div>`;
}
const mRows = (ctx, entries, o = {}) => rows(ctx, entries, { href: "m-mem-entry", ...o });
const M_ALL = list("export", "csv", "dentist", "webhook", "depot", "dates", "lanes");
const mListScreen = ctx => mPage(ctx, { body: mRows(ctx, M_ALL) + more(ctx, 7, 301) });
const mSearchScreen = ctx => mPage(ctx, { q: "export", set: { Project: "Exports +1", Written: "Last 90 days" }, count: "4 matches in 2 stores, best first", body: mRows(ctx, list("export", "csv", "repro", "proxy"), { q: "export" }) });

function mSheet(behind, label, title, html, ctx) {
  const { btn } = helpers(ctx);
  return `<div class="h-behind" aria-hidden="true" inert>${behind}</div><div class="h-mem-sheetwrap"><div class="h-mem-scrim" aria-hidden="true"></div><section class="h-mem-sheet" role="dialog" aria-modal="true" aria-label="${label}"><span class="h-mem-grab" aria-hidden="true"></span><header class="h-mem-sheet__h"><h2 class="h-h3">${title}</h2>${btn("Close", { v: "ghost", only: true, icon: "x" })}</header><div class="h-mem-sheet__b">${html}</div></section></div>`;
}
const mStoresScreen = ctx => mSheet(mListScreen(ctx), "Choose a store", "Store", storeOptions(ctx), ctx);
function mFiltersScreen(ctx) {
  const { ic, btn } = helpers(ctx);
  const set = { Strength: "Fading" };
  const html = `<ul class="h-mem-frows">${Object.entries({ ...FILTERS, ...set, Sort: "Newest" }).map(([k, v]) => `<li><button class="h-mem-frow" type="button" aria-haspopup="listbox"><span>${k}</span><span class="h-mem-frow__v ${set[k] ? "is-set" : ""}">${esc(v)}</span>${ic("chevron", 16)}</button></li>`).join("")}</ul><div class="h-mem-sheet__a">${btn("Clear all", { v: "tertiary" })}${btn("Show 2 entries", { v: "primary" })}</div>`;
  return mSheet(mListScreen(ctx), "Filters", "Filters", html, ctx);
}
function mFilterProjectScreen(ctx) {
  const { btn } = helpers(ctx);
  const behind = mPage(ctx, { set: { Project: "Exports +1" }, count: "5 entries in 2 stores", body: mRows(ctx, list("export", "csv", "phone", "repro", "proxy")) });
  return mSheet(behind, "Project filter", "Project", `${projectPicker(ctx)}<div class="h-mem-sheet__a">${btn("Clear", { v: "tertiary" })}${btn("Show 5 entries", { v: "primary" })}</div>`, ctx);
}
function mMoreScreen(ctx) {
  const c = withRail(ctx);
  const { ic } = helpers(c);
  const ICON = { notes: "notes", consoles: "terminal", org: "org", cron: "cron", limits: "limits", memory: "brain", dispatch: "route", hooks: "hook", activity: "pulse", skills: "skills", settings: "settings" };
  const html = `<ul class="h-mem-frows">${c.data.railV4.filter(r => ICON[r.id]).map(r => `<li><a class="h-mem-frow h-mem-frow--nav ${r.id === "memory" ? "is-on" : ""}" href="${r.id === "memory" ? c.href("m-mem") : "#"}" ${r.id === "memory" ? 'aria-current="page"' : ""}>${ic(ICON[r.id], 20)}<span>${r.label}</span>${ic("chevron", 16)}</a></li>`).join("")}</ul>`;
  return mSheet(mListScreen(ctx), "More", "More", html, c);
}

// A pushed view: back, a title, the content and a foot bar. A member keeps their app's header above it.
function mPushed(ctx, { title, body, foot = "", member = false }) {
  const { ic } = helpers(ctx);
  return `<div class="h-m h-mem-m h-mem-m--entry"><div class="h-mem-mtop">${member ? memberFrame(ctx, "memory", { mobile: true }) : ""}
<header class="h-mnav h-mnav--todo"><a class="h-mback" href="${ctx.href(member ? "m-mem-member" : "m-mem")}" aria-label="Back to Memory">${ic("back", 22)}<span>Memory</span></a><span class="h-mnav__id">${title}</span><span class="h-mem-navgap" aria-hidden="true"></span></header></div>
<main class="h-mem-mmain h-mem-mdetail">${body}</main>
<div class="h-mem-mfoot">${foot}</div></div>`;
}
const mAddScreen = ctx => mPushed(ctx, { title: "New entry", body: addForm(ctx, { mobile: true }) });
const mMemberAddScreen = ctx => mPushed(ctx, { title: "New entry", member: true, body: addForm(ctx, { mobile: true, stores: ADD_MEMBER, chosen: "support", text: NEW_MEMBER }) });
const mMemberHomeScreen = ctx => `<div class="h-m h-mem-m h-mem-m--home"><div class="h-mem-mtop">${memberFrame(ctx, "home", { mobile: true })}</div><main class="h-mem-mmain"><div class="h-mem-home"><h1 class="h-h2">Your boards</h1>${boardList(ctx)}</div></main><div></div></div>`;
function mDetail(ctx, e, { mode = "view", can = CAN_ALL, readOnly = "", member = false, noSession = false } = {}) {
  const editing = mode !== "view";
  return mPushed(ctx, { title: editing ? "Edit entry" : "Entry", member, body: detail(ctx, e, { mode, can, readOnly, mobile: true, noSession }), foot: editing ? "" : actions(ctx, e, can, { mobile: true }) });
}
const mEntryScreen = ctx => mDetail(ctx, E.export);
const mEditScreen = ctx => mDetail(ctx, E.export, { mode: "edit" });
const mConflictScreen = ctx => mDetail(ctx, E.export, { mode: "conflict" });
const mMoveScreen = ctx => moveDialog(ctx, mEntryScreen(ctx), true);
const mPrivateScreen = ctx => mPage(ctx, { store: "Personal", lock: true, top: privateNote(ctx), body: mRows(ctx, list("dentist", "updates", "permit"), { store: false }) + more(ctx, 3, 17) });
const mMovePrivateScreen = ctx => moveOutDialog(ctx, mDetail(ctx, E.dentist), true);
const mPinnedScreen = ctx => mPage(ctx, { tab: "pinned", top: pinnedNote, body: mRows(ctx, list("downtime", "deploy")) });
const mArchiveScreen = ctx => mPage(ctx, { tab: "archive", count: "23 archived entries", body: mRows(ctx, ARCHIVED, { href: "m-mem-archived" }) + more(ctx, 4, 23) });
const mArchivedScreen = ctx => mDetail(ctx, E.rows, { can: ["restore", "delete"] });
const mDeleteScreen = ctx => deleteDialog(ctx, mArchivedScreen(ctx), true);
const mReviewSkippedScreen = ctx => mPage(ctx, { tab: "review", review: 4, tools: skippedNote(ctx) + reviewFilter(ctx, [4, 2, 1, 1]), body: leftList(ctx) });
const mReviewScreen = ctx => mPage(ctx, { tab: "review", tools: reviewFilter(ctx), body: `<ul class="h-mem-sugs">${SUGGESTIONS.map((s, i) => suggestion(ctx, s, i)).join("")}</ul>`, foot: bulkBar(ctx, { mobile: true }) });
const mReviewChangeScreen = ctx => mSheet(mReviewScreen(ctx), "Change destination", "Move 3 entries to", `${storeChoices(ctx, { current: "", chosen: "research", stores: MOVABLE })}<div class="h-mem-sheet__a">${helpers(ctx).btn("Cancel", { v: "tertiary" })}${helpers(ctx).btn("Move 3 to Research", { v: "primary" })}</div>`, ctx);
const mActivityScreen = ctx => mPage(ctx, { tab: "activity", tools: activityTools(ctx), body: activityList(ctx, ACTIVITY, { mobile: true }) });
const mEmptyScreen = ctx => mPage(ctx, { store: "Research", review: 0, body: emptyState(ctx, researchEmpty) });
const mNoMatchScreen = ctx => mPage(ctx, { q: "forklift", set: { Kind: "Log", Written: "Today" }, count: "0 matches", body: emptyState(ctx, noMatch) });
const mLoadingScreen = ctx => mPage(ctx, { review: 0, body: skeleton(5) });
const mDegradedScreen = ctx => mPage(ctx, { q: "export", top: degraded(ctx), count: "4 matches by word", body: mRows(ctx, list("export", "csv", "repro"), { q: "export", unindexed: ["export"] }) });
const mMemberScreen = ctx => mPage(ctx, { member: true, store: "All your stores", review: 1, body: mRows(ctx, MEMBER, { href: "m-mem-member-entry" }) + more(ctx, 4, 103) });
const mMemberStoresScreen = ctx => mSheet(mMemberScreen(ctx), "Choose a store", "Store", storeOptions(ctx, { stores: MEMBER_STORES, allLabel: "All your stores", roles: ROLES }), ctx);
const mMemberEntryScreen = ctx => mDetail(ctx, E.lanes, { can: [], readOnly: READ_ONLY, member: true, noSession: true });

const css = px(String.raw`
/* ============ Memory: page ============ */
.h-mem{position:relative}
.h-mem-head{display:flex;align-items:center;gap:var(--s3);flex-wrap:wrap;min-height:36px;padding-bottom:var(--s2)}
.h-mem-storebtn{gap:6px}
.h-mem-tabs{display:flex;gap:var(--s1);border-bottom:1px solid var(--separator);flex:none;overflow-x:auto;scrollbar-width:none}
.h-mem-tab{display:flex;align-items:center;gap:6px;flex:none;height:40px;padding:0 var(--s3);border-bottom:2px solid transparent;margin-bottom:-1px;color:var(--ink-2);font-weight:500;white-space:nowrap}
.h-mem-tab:hover{color:var(--foreground)}
.h-mem-tab.is-on{color:var(--foreground);border-bottom-color:var(--accent);font-weight:600}
.h-mem-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.h-mem-body.has-side{grid-template-columns:minmax(0,1fr) 372px;column-gap:var(--s3);margin-right:calc(var(--s2) * -1)}
.h-mem-col{display:flex;flex-direction:column;min-height:0;min-width:0}
.h-mem-col>*{flex:none}
.h-mem-col>.h-mem-list{flex:1;min-height:0;overflow:auto;position:relative;padding-bottom:var(--s3)}
.h-mem-tools{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) 0 var(--s2)}
.h-mem-tools__s{display:flex;align-items:center;gap:var(--s2)}
.h-mem-tools__s .h-mem-search{flex:1;min-width:0}
.h-mem-tools__f{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.h-mem-tools__f .h-link{min-height:28px;padding:0 var(--s2)}
.h-mem-search .search-field__group{width:100%}
.h-mem-search .search-field__input{min-width:0}
.h-mem-tools .h-filter.is-set{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-mem-tools .h-filter.is-set .h-filter__k{color:var(--accent-soft-foreground)}
.h-mem-tools--act{flex-direction:row;flex-wrap:wrap;align-items:center}
.h-mem-hint{font-size:var(--fs-xs);color:var(--ink-2);margin-left:auto}
.h-mem-count{font-size:var(--fs-xs);color:var(--ink-2)}
.h-mem-col>.h-mem-count,.h-mem-list>div>.h-mem-count{padding:var(--s3) var(--s2) 0}
.h-mem-more{display:flex;align-items:center;justify-content:center;gap:var(--s3);padding:var(--s3) 0 0;font-size:var(--fs-xs);color:var(--ink-2)}

/* rows */
.h-mrows{display:flex;flex-direction:column}
.h-mr{border-bottom:1px solid var(--separator)}
.h-mr__main{display:flex;flex-direction:column;gap:6px;padding:10px var(--s2);border-radius:var(--r-md)}
.h-mr__main:hover{background:var(--hover)}
.h-mr.is-open .h-mr__main{background:var(--accent-soft)}
.h-mr__t{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;line-height:1.45}
.h-mr__m{display:flex;flex-wrap:wrap;align-items:center;gap:4px var(--s3);font-size:var(--fs-xs);line-height:1.25rem;color:var(--ink-2)}
.h-mr.is-open .h-mr__m,.h-mr.is-open .h-mr__m .h-str{color:var(--foreground)}
.h-mr.is-open .h-mem-store{background:var(--surface)}
.h-mem-proj{display:inline-flex;align-items:center;gap:4px}
.h-mem-store{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 8px;border-radius:10px;background:var(--default);color:var(--default-foreground);font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.h-mem .h-hl,.h-mem-m .h-hl{background:var(--warning-soft);color:var(--foreground);border-radius:3px;padding:0 1px}
.h-mr--skel{display:flex;flex-direction:column;gap:var(--s2);padding:14px var(--s2)}
.h-mr--skel .skeleton{display:block;height:14px;border-radius:6px}
.h-mr--skel .h-skel--meta{height:10px}

/* strength and state: a word always, the bars only repeat it */
.h-str{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);font-weight:500;color:var(--foreground);white-space:nowrap}
.h-str--1{color:var(--danger-soft-foreground)}
.h-str--2{color:var(--warning-soft-foreground)}
.h-str--arch{font-weight:400;color:var(--ink-2);white-space:normal}
.h-str__b{display:inline-flex;gap:2px}
.h-str__b i{width:5px;height:8px;border-radius:2px;background:color-mix(in oklab,var(--foreground) 18%,transparent)}
.h-str__b--3 i,.h-str__b--2 i:nth-child(-n+2),.h-str__b--1 i:nth-child(1){background:currentColor}

/* notices, empty */
.h-mem-note{display:flex;align-items:flex-start;gap:var(--s2);margin-top:var(--s3);padding:10px var(--s3);border-radius:var(--r-md);font-size:.8125rem;line-height:1.45;background:var(--surface-secondary)}
.h-mem-note .ic{margin-top:2px}
.h-mem-note--warning{background:var(--warning-soft);color:var(--foreground)}
.h-mem-note--warning .ic{color:var(--warning-soft-foreground)}
.h-mem-empty{display:flex;flex-direction:column;align-items:center;gap:var(--s2);max-width:380px;margin:0 auto;padding:56px var(--s4);text-align:center}
.h-mem-empty__ic{display:flex;width:48px;height:48px;align-items:center;justify-content:center;border-radius:var(--r-lg);background:var(--default);color:var(--ink-2)}
.h-mem-empty .button{margin-top:var(--s2)}

/* details panel */
.h-mem-side{display:flex;flex-direction:column;min-height:0;margin:var(--s3) 0 var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-mem-side__h{display:flex;align-items:center;gap:2px;padding:var(--s2) var(--s2) var(--s1) var(--s4)}
.h-mem-side__h .button--icon-only{width:32px;min-width:32px}
.h-mem-side__b{flex:1;min-height:0;overflow:auto;position:relative;display:flex;flex-direction:column;gap:var(--s3);padding:var(--s1) var(--s4) var(--s4)}
.h-mem-side__b>*{flex:none}
.h-mem-side .h-mem-store,.h-mem-side .h-count{background:var(--surface)}
.h-mem-chips{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2)}
.h-mem-kind{font-size:var(--fs-xs);color:var(--ink-2);font-weight:500}
.h-mem-text{font-size:var(--fs-md);line-height:1.55;overflow-wrap:anywhere}
.h-mem-actions{display:flex;flex-wrap:wrap;gap:6px}
.h-mem-actions .button{gap:5px;padding:0 10px}
.h-mem-side .button--secondary{--button-bg:var(--surface);background:var(--surface)}
.h-mem-ro{font-size:var(--fs-xs);line-height:1.45;color:var(--ink-2)}
.h-mem-sec{display:flex;flex-direction:column;gap:6px;padding-top:var(--s3);border-top:1px solid var(--separator)}
.h-mem-sec__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-mem-say{display:flex;flex-wrap:wrap;gap:4px var(--s2);align-items:center;font-size:.8125rem;line-height:1.45}
.h-mem-say--q{color:var(--ink-2);font-size:var(--fs-xs)}
.h-mem-props{display:flex;flex-direction:column;gap:2px}
.h-mem-prop{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;gap:var(--s2);min-height:26px}
.h-mem-prop dt{font-size:var(--fs-xs);color:var(--ink-2)}
.h-mem-prop dd{margin:0;font-size:.8125rem;font-weight:500}
.h-mem-link{font-size:.8125rem}
.h-mem-hist{display:flex;flex-direction:column;gap:var(--s3)}
.h-mem-hist__h{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px var(--s2);font-size:.8125rem}
.h-mem-hist__n{font-size:var(--fs-xs);color:var(--ink-2)}
.h-mem-diff{display:flex;flex-direction:column;gap:4px;margin:6px 0 0}
.h-mem-diff>div{display:grid;grid-template-columns:48px minmax(0,1fr);gap:var(--s2);font-size:var(--fs-xs);line-height:1.45}
.h-mem-diff dt{color:var(--ink-2)}
.h-mem-diff dd{margin:0}

/* edit */
.h-mem-edit{display:flex;flex-direction:column;gap:var(--s3)}
.h-mem-edit .h-mem-note{margin-top:0}
.h-mem-fld{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.h-mem-fld__l{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-mem-fld .tabs{align-self:flex-start}
.h-mem-fld__h{display:flex;justify-content:space-between;gap:var(--s3);font-size:var(--fs-xs);line-height:1.45;color:var(--ink-2)}
.h-mem-ta{width:100%;resize:none;line-height:1.5}
.h-mem-side .h-mem-ta{--field-background:var(--surface);background:var(--surface)}
.h-mem-current{padding:var(--s2) var(--s3);border-radius:var(--r-md);border:1px solid var(--separator);font-size:.8125rem;line-height:1.5}
.h-mem-edit__a{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:var(--s2)}

/* popovers and option lists */
.h-mem-pop{position:absolute;z-index:8;color:var(--foreground)}
/* the overlay shadow does not show on the dark canvas, so layers get an edge there */
[data-theme="dark"] .h-mem-pop.popover,[data-theme="dark"] .h-mem-dlg{box-shadow:0 0 0 1px var(--line),var(--overlay-shadow)}
.h-mem-pop .popover__dialog{padding:var(--s2);display:flex;flex-direction:column;gap:var(--s1)}
.h-mem-opts,.h-mem-choices{display:flex;flex-direction:column;gap:1px}
.h-mem-opt{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:32px;padding:4px var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;text-align:left;color:var(--foreground);cursor:pointer}
.h-mem-opt:hover{background:var(--hover)}
.h-mem-opt.is-on{background:var(--accent-soft)}
.h-mem-opt[disabled]{cursor:default;color:var(--ink-2)}
.h-mem-opt[disabled]:hover{background:none}
.h-mem-opt__c{flex:none;width:16px;display:inline-flex;color:var(--accent-soft-foreground)}
.h-mem-opt__t{flex:1;min-width:0;display:flex;flex-direction:column}
.h-mem-opt__n{display:flex;align-items:center;gap:6px;font-weight:500}
.h-mem-opt__s{font-size:var(--fs-xs);line-height:1.35;color:var(--ink-2)}
.h-mem-opt.is-on .h-mem-opt__s,.h-mem-opt.is-on .h-mem-opt__note{color:var(--foreground)}
.h-mem-opt__note{font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
.h-mem-opt__num{flex:none;min-width:28px;text-align:right;font-size:var(--fs-xs);color:var(--ink-2)}
.h-mem-opt.is-on .h-mem-opt__num{color:var(--foreground)}
.h-mem-radio{flex:none;width:16px;height:16px;border-radius:50%;border:1.5px solid var(--muted);background:var(--surface)}
.h-mem-radio.is-on{border:5px solid var(--accent)}
.h-mem-lbl{padding:var(--s2) var(--s2) var(--s1);font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-mem-opt.checkbox{flex-direction:row;margin:0}
.h-mem-opt .checkbox__control{flex:none;--border-width-field:1.5px;--field-border:var(--muted)}
.h-mem-find .search-field{width:100%}

/* dialogs */
.modal__backdrop.h-mem-back{position:fixed;inset:0;width:100vw;height:100vh;z-index:20;display:flex;align-items:center;justify-content:center}
.h-mem-dlg{width:460px;max-height:calc(100vh - 48px);overflow:auto;display:flex;flex-direction:column;gap:var(--s4);padding:var(--s6);border-radius:var(--r-xl);background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow)}
.h-mem-dlg__b{display:flex;flex-direction:column;gap:var(--s3);line-height:1.5}
.h-mem-dlg__f{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:var(--s2)}
/* HeroUI's solid danger button is under 4.5:1 for small text in both themes; one step darker passes */
.h-mem-dlg .button--danger,.h-mem-sheet .button--danger{--button-bg:color-mix(in oklab,var(--danger) 80%,black);--button-bg-hover:color-mix(in oklab,var(--danger) 70%,black);background:var(--button-bg);color:#fff}
.h-mem-quote{padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary);font-size:.8125rem}
.h-mem-readers{display:flex;flex-direction:column;gap:var(--s2)}
.h-mem-readers li{display:flex;align-items:center;gap:var(--s2)}
.h-mem-reader__n{flex:1;font-weight:500}

/* review */
.h-mem-rf{padding:var(--s3) 0 var(--s2)}
.h-mem-rf .tabs__tab{width:auto;white-space:nowrap}
.h-mem-bulk{display:flex;align-items:center;flex-wrap:wrap;gap:var(--s2);padding:var(--s2);border-radius:var(--r-md);background:var(--surface-secondary)}
.h-mem-bulk .button--secondary{--button-bg:var(--surface);background:var(--surface)}
.h-mem-pick{display:inline-flex;flex:none;align-items:flex-start;justify-content:center;width:24px;height:24px;cursor:pointer}
.h-mem-pick input{width:16px;height:16px;margin:4px 0 0;accent-color:var(--accent);cursor:pointer}
.h-mem-sugs{display:flex;flex-direction:column}
.h-mem-sug{display:flex;gap:var(--s2);padding:var(--s3) var(--s2);border-bottom:1px solid var(--separator)}
.h-mem-sug__b{position:relative;flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.h-mem-sug__h{display:flex;align-items:center;justify-content:space-between;gap:var(--s2);font-size:var(--fs-xs);color:var(--ink-2)}
.h-mem-sk{display:inline-flex;align-items:center;gap:5px;font-weight:600;color:var(--foreground)}
.h-mem-sug__t{line-height:1.45}
.h-mem-sug__w{display:flex;align-items:center;flex-wrap:wrap;gap:var(--s2);font-size:var(--fs-xs)}
.h-mem-sug__y{font-size:var(--fs-xs);color:var(--ink-2)}
.h-mem-sug__f{display:flex;align-items:center;gap:5px;font-size:var(--fs-xs);font-weight:600;color:var(--warning-soft-foreground)}
.h-mem-pick input.h-mem-mixed{appearance:none;border-radius:4px;background:linear-gradient(var(--accent-foreground),var(--accent-foreground)) center/8px 2px no-repeat,var(--accent)}
.h-mem-sug__a{display:flex;flex-wrap:wrap;gap:6px}

/* activity */
.h-mem-day{padding:var(--s3) var(--s2) var(--s1);font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-mem-act{display:flex;gap:var(--s3);padding:10px var(--s2);border-bottom:1px solid var(--separator)}
.h-mem-act__ic{display:inline-flex;flex:none;width:24px;height:24px;align-items:center;justify-content:center;border-radius:var(--r-sm);background:var(--default);color:var(--default-foreground)}
.h-mem-act__b{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.h-mem-act__t{line-height:1.45}
.h-mem-act__y,.h-mem-act__w{font-size:var(--fs-xs);line-height:1.45;color:var(--ink-2)}
.h-mem-act__w{display:flex;flex-wrap:wrap;gap:0 var(--s3);align-items:center}
.h-mem-act__w .h-link{font-size:var(--fs-xs)}
.h-mem-act--refused{background:var(--danger-soft);border-radius:var(--r-md);border-bottom-color:transparent;margin-bottom:2px}
.h-mem-act--refused .h-mem-act__ic{background:var(--surface);color:var(--danger-soft-foreground)}
.h-mem-act--refused .h-mem-act__y,.h-mem-act--refused .h-mem-act__w,.h-mem-act--refused .h-when{color:var(--foreground)}
.h-mem-refused{display:inline-block;padding:0 7px;border-radius:8px;background:var(--surface);color:var(--danger-soft-foreground);font-size:var(--fs-xs);font-weight:600}

/* ---- board member ---- */
.h-mem-member{height:100vh;display:flex;flex-direction:column;align-items:center}
.h-mem-member__p{flex:1;display:flex;flex-direction:column;width:calc(100% - 16px);max-width:1040px;min-height:0;margin-bottom:var(--s2);border-radius:var(--r-xl);overflow:hidden;background:var(--surface)}
.h-mem--member{flex:1}
.h-mem-member .h-mem-body{padding-bottom:var(--s2)}
.h-mem-up{display:inline-flex;align-items:center;gap:4px;align-self:flex-start;font-size:var(--fs-xs);font-weight:500;color:var(--accent-soft-foreground);min-height:28px}
.h-mf{display:flex;flex:none;align-items:center;gap:var(--s3);width:100%;padding:var(--s2) var(--s6)}
.h-mf__brand{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:var(--s2);border-radius:10px;font-weight:600}
.h-mf__boards{display:flex;flex:1;min-width:0;gap:var(--s1);overflow-x:auto;scrollbar-width:none}
.h-mf__pill{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 var(--s3);border-radius:999px;font-size:.8125rem;font-weight:500;color:var(--ink-2);white-space:nowrap}
.h-mf__pill:hover{background:var(--hover)}
.h-mf__pill.is-on{background:var(--default);color:var(--foreground)}
.h-mf__me{display:inline-flex;flex:none;width:32px;height:32px;align-items:center;justify-content:center;padding:0;border:0;border-radius:50%;background:none;cursor:pointer}
.h-mem-home{display:flex;flex-direction:column;gap:var(--s4);width:100%;max-width:640px;margin:0 auto;padding:var(--s8) var(--s6)}
.h-mem-boards{border-radius:var(--r-lg);background:var(--surface-secondary);overflow:hidden}
.h-mem-boards li+li{border-top:1px solid var(--separator)}
.h-mem-board{display:flex;align-items:center;gap:var(--s2);min-height:52px;padding:0 var(--s4)}
.h-mem-board strong{flex:1}
.h-mem-board span{font-size:.8125rem;color:var(--ink-2)}

/* ============ focus ============ */
/* These sit against the edge of a box that scrolls or clips, so their ring is drawn inside them. */
.h-mr__main:focus-visible,.h-mem-board:focus-visible,.h-mf__boards .h-mf__pill:focus-visible,button.h-mem-opt:focus-visible:not(.button),button.h-mem-frow:focus-visible:not(.button),a.h-mem-frow:focus-visible,.h-mem-m .h-mback:focus-visible,.h-mem-m .h-mtab:focus-visible{outline-offset:-2px}
.h-mem-tab:focus-visible{outline-offset:-3px}
/* button rings are drawn 4px outside: bring a focused one far enough into view to show all of it */
.h-mem-list,.h-mem-side__b,.h-mem-mmain,.h-mem-sheet__b,.h-mem-dlg{scroll-padding-block:8px}

/* ============ phone ============ */
.h-mem-m{grid-template-rows:auto minmax(0,1fr) auto;position:relative}
.h-mem-mhead{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s2) var(--s4) 0;min-width:0}
.h-mem-mtitle{display:flex;align-items:center;justify-content:space-between;gap:var(--s3);flex-wrap:wrap}
.h-mem-mtitle .h-mem-storebtn{height:44px}
.h-mem-m .h-mem-tabs{margin:0 calc(var(--s4) * -1);padding:0 var(--s2);gap:0}
.h-mem-m .h-mem-tab{height:44px;padding:0 10px}
.h-mem-up.h-mem-up--m{min-height:44px;font-size:var(--fs-sm)}
.h-mem-mmain{min-height:0;overflow:auto;position:relative;padding:0 var(--s2) var(--s3)}
.h-mem-mmain>.h-mem-note,.h-mem-mmain>.h-mem-tools,.h-mem-mmain>.h-mem-rf{margin-left:var(--s2);margin-right:var(--s2)}
.h-mem-msearch{display:flex;gap:var(--s2);padding:var(--s3) var(--s2) var(--s2)}
.h-mem-msearch .h-mem-search{flex:1;min-width:0}
.h-mem-m .search-field__input{min-height:44px}
.h-mem-m .search-field__group{min-height:44px}
.h-mem-mfilter{gap:6px;min-width:44px;padding:0 var(--s3)}
.h-mem-applied{display:flex;flex-wrap:wrap;gap:0 6px;padding:0 var(--s2)}
.h-mem-fchip{position:relative;display:inline-flex;align-items:center;gap:6px;height:44px;padding:0 var(--s3);border:0;background:none;font:inherit;font-size:var(--fs-xs);color:var(--accent-soft-foreground);z-index:0;cursor:pointer}
.h-mem-fchip::before{content:"";position:absolute;inset:8px 0;border-radius:14px;background:var(--accent-soft);z-index:-1}
.h-mem-m .h-mem-mmain>.h-mem-count,.h-mem-mmain>div>.h-mem-count{padding:var(--s2) var(--s2) 0}
.h-mem-m .h-mr__main{min-height:44px;padding:var(--s3) var(--s2)}
.h-mem-m .h-mr__t{font-size:var(--fs-md);-webkit-line-clamp:3}
.h-mem-mfoot{min-width:0}
.h-mem-m .h-mem-tools--act{padding-bottom:var(--s1)}
.h-mem-m .h-mem-tools--act .tabs__tab{height:44px;min-height:44px;width:auto;white-space:nowrap}
.h-mem-m .h-mem-tools--act .tabs__list-container{border-radius:26px}
.h-mem-m .h-mem-hint{width:100%;margin:0}
.h-mem-m .h-mem-rf .tabs__tab{height:44px;min-height:44px;padding:0 6px;font-size:.8125rem}
.h-mem-m .h-mem-rf .tabs__list-container{border-radius:26px}
.h-mem-m .h-mem-rf .h-count{margin-left:4px}
.h-mem-m .h-mem-pick{width:44px;height:44px;align-items:center}
.h-mem-m .h-mem-pick input{width:20px;height:20px;margin:0}
.h-mem-m .h-mem-sug{gap:0;padding:var(--s3) var(--s2) var(--s3) 0}
.h-mem-m .h-mem-sug>.h-mem-pick{margin-top:-10px}
.h-mem-m .h-mem-bulk{border-radius:0;border-top:1px solid var(--separator);padding:var(--s2);gap:6px}
.h-mem-m .h-mem-bulk .h-grow{display:none}
.h-mem-m .h-mem-bulk__n{flex:1 1 calc(100% - 56px)}
.h-mem-m .h-mem-bulk .button{flex:1 1 0;gap:6px;padding:0 var(--s2)}
.h-mem-m .h-mem-bulk .h-mem-pick{margin-right:0}
.h-mem-m .h-mem-link,.h-mem-m .h-mem-act__w .h-link{display:inline-flex;align-items:center;min-height:44px;min-width:44px}
.h-mem-m--entry .h-mnav__id{font-weight:600}
.h-mem-navgap{width:44px;height:44px}
.h-mem-mdetail{display:flex;flex-direction:column;gap:var(--s4);padding:var(--s2) var(--s4) var(--s4)}
.h-mem-mdetail>*{flex:none}
.h-mem-mdetail .h-mem-prop{min-height:30px}
.h-mem-mdetail .h-mem-prop:has(a){min-height:44px}
.h-mem-mdetail .h-mem-edit .tabs__tab{height:44px;min-height:44px;width:auto;padding:0 var(--s5)}
.h-mem-mdetail .h-mem-edit .tabs__list-container{border-radius:26px}
.h-mem-mdetail .h-mem-edit__a .button{flex:1}
.h-mem-mactions{display:flex;flex-wrap:wrap;gap:var(--s2);padding:var(--s2) var(--s3) var(--s3);border-top:1px solid var(--separator)}
.h-mem-mactions .button{flex:1 1 auto;gap:6px;padding:0 var(--s2)}

.h-mem-m .h-mf{gap:var(--s2);padding:var(--s1) var(--s3) 0}
.h-mem-m .h-mem-mhead>.h-mf{margin:calc(var(--s2) * -1) calc(var(--s4) * -1) 0;width:auto}
.h-mem-m .h-mf__l{display:none}
.h-mem-m .h-mf__brand{width:44px;height:44px;margin-left:calc(var(--s2) * -1)}
.h-mem-m .h-mf__pill{min-height:44px}
.h-mem-m .h-mf__pill--ic{width:44px;padding:0}
.h-mem-m .h-mf__me{width:44px;height:44px}
.h-mem-m .h-mem-home{padding:var(--s4) var(--s2)}
.h-mem-mtop{min-width:0}
.h-mem-m .h-mem-madd{flex:none;gap:4px;padding:0 var(--s3)}
.h-mem-mdetail .h-mem-choices .h-mem-opt{min-height:48px;font-size:var(--fs-sm)}
.h-mem-mdetail .h-mem-edit__a .button{min-height:44px}
.h-mem-bulk__n{display:flex;flex-direction:column;line-height:1.3}
.h-mem-bulk__n span{font-size:var(--fs-xs);color:var(--ink-2)}

/* phone sheets */
.h-mem-sheetwrap{position:fixed;inset:0;z-index:30}
.h-mem-scrim{position:absolute;inset:0;background:color-mix(in oklab,var(--foreground) 45%,transparent)}
[data-theme="dark"] .h-mem-scrim{background:color-mix(in oklab,var(--background) 75%,transparent)}
.h-mem-sheet{position:absolute;left:0;right:0;bottom:0;max-height:92%;display:flex;flex-direction:column;border-radius:var(--r-xl) var(--r-xl) 0 0;background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow);overflow:hidden}
.h-mem-grab{flex:none;align-self:center;width:36px;height:4px;margin:var(--s2) 0 var(--s1);border-radius:2px;background:var(--separator)}
.h-mem-sheet__h{display:flex;align-items:center;justify-content:space-between;padding:0 var(--s2) 0 var(--s4)}
.h-mem-sheet__h .button--icon-only{width:44px;min-width:44px;height:44px}
.h-mem-sheet__b{min-height:0;overflow:auto;position:relative;padding:0 var(--s3) var(--s4)}
.h-mem-sheet .h-mem-opt{min-height:48px;font-size:var(--fs-sm)}
.h-mem-sheet .search-field{width:100%}
.h-mem-sheet .h-mem-find{padding-top:var(--s1)}
.h-mem-sheet .search-field__group,.h-mem-sheet .search-field__input{min-height:44px}
.h-mem-sheet .button{min-height:44px}
.h-mem-sheet__a{display:flex;justify-content:flex-end;gap:var(--s2);padding-top:var(--s3)}
.h-mem-sheet__a .button{flex:1}
.h-mem-dlg--m{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s2) var(--s4) var(--s4)}
.h-mem-dlg--m .h-mem-dlg__f{flex-direction:column-reverse;flex-wrap:nowrap;align-items:stretch}
.h-mem-dlg--m .h-mem-dlg__f .button{width:100%;flex:none}
.h-mem-dlg--m .h-mem-choices{gap:0}
.h-mem-frows{display:flex;flex-direction:column}
.h-mem-frows li+li{border-top:1px solid var(--separator)}
.h-mem-frow{display:flex;align-items:center;gap:var(--s3);width:100%;min-height:52px;padding:0 var(--s2);border:0;background:none;font:inherit;font-size:var(--fs-md);text-align:left;color:var(--foreground);cursor:pointer}
.h-mem-frow>span:first-of-type{flex:1}
.h-mem-frow .h-mem-frow__v{flex:none;font-size:var(--fs-sm);color:var(--ink-2)}
.h-mem-frow__v.is-set{font-weight:600;color:var(--accent-soft-foreground)}
.h-mem-frow .ic{color:var(--ink-2)}
.h-mem-frow--nav{min-height:48px}
.h-mem-frow--nav.is-on{background:var(--accent-soft);border-radius:var(--r-md);font-weight:600}
`);

// These screens carry their own <style>, so no other screen changes.
const own = fn => ctx => `<style>${css}</style>` + fn(ctx);
const SCREENS = [
  ["mem-list", "Memory: one store", memListScreen],
  ["mem-all", "Memory: search all stores", memAllScreen],
  ["mem-stores", "Memory: store switcher", memStoresScreen],
  ["mem-filter-strength", "Memory: strength filter", memFilterStrengthScreen],
  ["mem-filter-project", "Memory: project filter", memFilterProjectScreen],
  ["mem-entry", "Memory: entry details", memEntryScreen],
  ["mem-edit", "Memory: edit", memEditScreen],
  ["mem-conflict", "Memory: edit conflict", memConflictScreen],
  ["mem-add", "Memory: add an entry", memAddScreen],
  ["mem-move", "Memory: move", memMoveScreen],
  ["mem-pinned", "Memory: Pinned", memPinnedScreen],
  ["mem-review", "Memory: Review", memReviewScreen],
  ["mem-review-change", "Memory: Review, change one", memReviewChangeScreen],
  ["mem-review-skipped", "Memory: Review, after a bulk accept", memReviewSkippedScreen],
  ["mem-archive", "Memory: Archive", memArchiveScreen],
  ["mem-delete", "Memory: delete for good", memDeleteScreen],
  ["mem-activity", "Memory: Activity", memActivityScreen],
  ["mem-private", "Memory: private store", memPrivateScreen],
  ["mem-move-private", "Memory: move out of a private store", memMovePrivateScreen],
  ["mem-member-home", "Member: the way in", memMemberHomeScreen],
  ["mem-member", "Memory: board member", memMemberScreen],
  ["mem-member-add", "Memory: board member, add", memMemberAddScreen],
  ["mem-member-entry", "Memory: board member, read only", memMemberEntryScreen],
  ["mem-empty", "Memory: empty store", memEmptyScreen],
  ["mem-nomatch", "Memory: no matches", memNoMatchScreen],
  ["mem-loading", "Memory: loading", memLoadingScreen],
  ["mem-degraded", "Memory: backend down", memDegradedScreen],
  ["m-mem-more", "Phone memory: under More", mMoreScreen],
  ["m-mem", "Phone memory: all stores", mListScreen],
  ["m-mem-search", "Phone memory: search", mSearchScreen],
  ["m-mem-stores", "Phone memory: store switcher", mStoresScreen],
  ["m-mem-filters", "Phone memory: filters", mFiltersScreen],
  ["m-mem-filter-project", "Phone memory: project filter", mFilterProjectScreen],
  ["m-mem-entry", "Phone memory: entry", mEntryScreen],
  ["m-mem-edit", "Phone memory: edit", mEditScreen],
  ["m-mem-conflict", "Phone memory: edit conflict", mConflictScreen],
  ["m-mem-add", "Phone memory: add an entry", mAddScreen],
  ["m-mem-move", "Phone memory: move", mMoveScreen],
  ["m-mem-pinned", "Phone memory: Pinned", mPinnedScreen],
  ["m-mem-review", "Phone memory: Review", mReviewScreen],
  ["m-mem-review-change", "Phone memory: Review, change", mReviewChangeScreen],
  ["m-mem-review-skipped", "Phone memory: Review, after a bulk accept", mReviewSkippedScreen],
  ["m-mem-archive", "Phone memory: Archive", mArchiveScreen],
  ["m-mem-archived", "Phone memory: archived entry", mArchivedScreen],
  ["m-mem-delete", "Phone memory: delete for good", mDeleteScreen],
  ["m-mem-activity", "Phone memory: Activity", mActivityScreen],
  ["m-mem-private", "Phone memory: private store", mPrivateScreen],
  ["m-mem-move-private", "Phone memory: move out of private", mMovePrivateScreen],
  ["m-mem-member-home", "Phone member: the way in", mMemberHomeScreen],
  ["m-mem-member", "Phone memory: board member", mMemberScreen],
  ["m-mem-member-add", "Phone memory: member, add", mMemberAddScreen],
  ["m-mem-member-stores", "Phone memory: member's stores", mMemberStoresScreen],
  ["m-mem-member-entry", "Phone memory: member, read only", mMemberEntryScreen],
  ["m-mem-empty", "Phone memory: empty store", mEmptyScreen],
  ["m-mem-nomatch", "Phone memory: no matches", mNoMatchScreen],
  ["m-mem-loading", "Phone memory: loading", mLoadingScreen],
  ["m-mem-degraded", "Phone memory: backend down", mDegradedScreen],
];
export const screenIds = SCREENS.map(s => s[0]);
export const screenLabels = Object.fromEntries(SCREENS.map(s => [s[0], s[1]]));
export const screens = Object.fromEntries(SCREENS.map(([id, , fn]) => [id, own(fn)]));
