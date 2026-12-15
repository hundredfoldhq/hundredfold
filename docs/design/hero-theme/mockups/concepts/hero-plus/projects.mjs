import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";
import { todoParts } from "./pages.mjs";

// Hero · Advanced: projects inside departments, and boards at any scope (spec 018-todo-projects).
// Screens: proj-picker, proj-picker-several, proj-board, proj-board-several, proj-new, proj-todo,
// m-proj-picker, m-proj-board. Sample data only: the kit's departments and Todo ids, plus invented projects.
// Nothing here is product code. It reuses the shell, the board card and the HeroUI primitives.

// ---------------------------------------------------------------- sample data
// A project is a name inside one department; a Todo is in one project or in none (spec FR-002).
// open = Todos that are not done. `none` = the department's Todos in no project.
const PLACES = [
  { slug: "personal", name: "Personal", prefix: "ME", private: true, personal: true, open: 6, note: "Only you",
    projects: [{ slug: "house-move", name: "House move", open: 3 }, { slug: "tax", name: "Tax", open: 2 }], none: 1 },
  { slug: "platform", name: "Platform", prefix: "PLT", open: 7,
    projects: [{ slug: "integrations", name: "Integrations", open: 4 }, { slug: "exports", name: "Exports", open: 1 }, { slug: "audit-log", name: "Audit log", open: 1 }], none: 1 },
  { slug: "support", name: "Support", prefix: "SUP", open: 3, projects: [{ slug: "macros", name: "Macros", open: 1 }], none: 2 },
  { slug: "research", name: "Research", prefix: "RSH", open: 2, projects: [{ slug: "route-lanes", name: "Route lanes", open: 1 }], none: 1 },
];
const YOURS = [{ slug: "move-planning", name: "Move planning", prefix: "MOV", private: true, open: 4, projects: [], none: 4 }];
const ATTENTION = 3, EVERYTHING = 22;

// Todo -> project (a sub-Todo has none of its own, it follows its root). Absent = no project.
const PROJECT_OF = { "PLT-219": "integrations", "PLT-221": "integrations", "PLT-228": "integrations", "PLT-226": "integrations", "PLT-214": "exports", "PLT-223": "audit-log", "SUP-88": "macros", "SUP-74": "macros", "RSH-31": "route-lanes" };
const DEPT_OF = id => ({ PLT: "platform", SUP: "support", RSH: "research" })[id.slice(0, 3)];
const placeBy = slug => PLACES.find(p => p.slug === slug);
const projName = (dept, slug) => placeBy(dept).projects.find(p => p.slug === slug).name;

const ICONS = {
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5"/><path d="M5.5 9v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M10 13h4"/>',
  pencil: '<path d="M12 20h8"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
};
function helpers(ctx) {
  const k = kit(ctx);
  const ic = (name, size = 16, extra = "") => ICONS[name]
    ? `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${ICONS[name]}</svg>`
    : k.ic(name, size, extra);
  return { k, ic };
}

// ---------------------------------------------------------------- the picker: a tree with check boxes
// Each row has three separate targets: fold (departments), tick box, and the row itself (opens that scope).
// State is text or shape as well as colour: a tick mark for ticked, a check beside the name for the board that is open.
const TICK = '<svg data-slot="checkbox-default-indicator--checkmark" viewBox="0 0 17 18" aria-hidden="true"><polyline fill="none" points="1 9 7 14 15 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const tickBox = (on, label) => `<label class="checkbox h-pj-tick" data-selected="${on}"><input class="h-sr" type="checkbox" ${on ? "checked" : ""} aria-label="${esc(label)}"><span class="checkbox__control"><span class="checkbox__indicator">${on ? TICK : ""}</span></span></label>`;

// opts: current "platform" (the open department board) | null, unfolded: [slugs], ticked: ["platform.integrations", ...],
// sheet: phone sheet, manage: show "New project" under unfolded departments the reader may manage
function pickerTree(ctx, { current = null, unfolded = [], ticked = [], manage = true } = {}) {
  const { ic } = helpers(ctx);
  const isTicked = ref => ticked.includes(ref);
  const count = n => `<span class="h-pj-n h-num">${n}</span>`;
  const priv = `<span class="h-pj-priv" role="img" aria-label="Private board: only members can see it">${ic("lock", 12)}<span>Private</span></span>`;

  const lens = (icon, label, right) => `<div class="h-pj-row h-pj-row--lens" role="none"><span class="h-pj-fold h-pj-fold--gap" aria-hidden="true"></span><button class="h-pj-main" type="button" role="treeitem" aria-level="1"><span class="h-pj-lensic">${ic(icon, 16)}</span><span class="h-pj-name">${label}</span>${right}</button></div>`;

  const projRow = (place, p) => {
    const ref = `${place.slug}.${p ? p.slug : "-"}`;
    const name = p ? p.name : "No project";
    const on = isTicked(ref);
    return `<div class="h-pj-row h-pj-row--proj ${on ? "is-ticked" : ""} ${p ? "" : "is-none"}" role="none"><span class="h-pj-fold h-pj-fold--gap" aria-hidden="true"></span>${tickBox(on, `Select ${name} in ${place.name}`)}<button class="h-pj-main" type="button" role="treeitem" aria-level="2" aria-selected="${on}" aria-label="Open ${esc(name)} in ${esc(place.name)}, ${p ? p.open : place.none} open"><span class="h-pj-name">${esc(name)}</span>${count(p ? p.open : place.none)}</button></div>`;
  };
  const deptRow = place => {
    const open = unfolded.includes(place.slug) || current === place.slug;
    const on = isTicked(place.slug);
    const cur = current === place.slug;
    const kids = open ? `<div class="h-pj-kids" role="group" aria-label="${esc(place.name)} projects">${place.projects.map(p => projRow(place, p)).join("")}${projRow(place, null)}${manage ? `<div class="h-pj-row h-pj-row--new" role="none"><span class="h-pj-fold h-pj-fold--gap" aria-hidden="true"></span><button class="h-pj-main h-pj-newbtn" type="button" role="treeitem" aria-level="2"><span class="h-pj-plus">${ic("plus", 14)}</span><span class="h-pj-name">New project in ${esc(place.name)}</span></button></div>` : ""}</div>` : "";
    const pre = `<span class="h-pj-pre h-id">${place.prefix}</span>`;
    return `<div class="h-pj-dept ${open ? "is-open" : ""}"><div class="h-pj-row h-pj-row--dept ${on ? "is-ticked" : ""} ${cur ? "is-cur" : ""}" role="none"><button class="h-pj-fold" type="button" tabindex="-1" aria-label="${open ? "Fold" : "Unfold"} ${esc(place.name)}" aria-expanded="${open}">${ic(open ? "chevdown" : "chevron", 16)}</button>${tickBox(on, `Select ${place.name}, the whole department`)}<button class="h-pj-main" type="button" role="treeitem" aria-level="1" aria-expanded="${open}" aria-selected="${on}" ${cur ? 'aria-current="true"' : ""} aria-label="Open ${esc(place.name)} board, ${place.open} open">${pre}<span class="h-pj-name">${esc(place.name)}</span>${cur ? `<span class="h-pj-cur">${ic("check", 14)}<span class="h-pj-curt">Open</span></span>` : ""}${place.note ? `<span class="h-pj-note">${place.note}</span>` : ""}${place.private ? priv : ""}${count(place.open)}</button></div>${kids}</div>`;
  };
  const personal = placeBy("personal");
  return `<div class="h-pj-tree" role="tree" aria-label="Boards and projects" aria-multiselectable="true">
<p class="h-pj-lbl">Your personal board</p>
${deptRow(personal)}
<div class="h-pj-sep" role="separator"></div>
<p class="h-pj-lbl">Boards</p>
${lens("bell", "Attention", `<span class="h-pj-attn h-num" aria-label="${ATTENTION} need attention">${ATTENTION}</span>`)}
${lens("globe", "Everything", count(EVERYTHING))}
${PLACES.filter(p => !p.personal).map(deptRow).join("")}
<p class="h-pj-lbl">Yours</p>
${YOURS.map(deptRow).join("")}
<div class="h-pj-sep" role="separator"></div>
<div class="h-pj-row h-pj-row--lens" role="none"><span class="h-pj-fold h-pj-fold--gap" aria-hidden="true"></span><button class="h-pj-main" type="button" role="treeitem" aria-level="1"><span class="h-pj-lensic">${ic("plus", 16)}</span><span class="h-pj-name">New board</span><span class="h-pj-hint">Private by default</span></button></div>
</div>`;
}

function pickerFoot(ticked) {
  if (!ticked.length) return "";
  const n = ticked.length;
  return `<footer class="h-pj-foot"><div class="h-pj-foot__r"><p class="h-pj-foot__t" role="status"><strong>${n} ${n === 1 ? "project" : "projects"}</strong> ticked</p><span class="h-grow"></span><button class="button button--tertiary button--sm" type="button"><span>Clear</span></button><button class="button button--primary button--sm" type="button"><span>Show ${n} ${n === 1 ? "project" : "projects"}</span></button></div>
<p class="h-pj-foot__h">A board shows projects or departments, not both. Ticking the other kind clears the first.</p></footer>`;
}

function pickerMenu(ctx, opts) {
  const { k } = helpers(ctx);
  return `<div class="h-pj-menu popover" role="dialog" aria-label="Boards and projects"><div class="popover__dialog">
<div class="h-pj-find">${k.search("Find a board or project", { label: "Find a board or project" })}</div>
<div class="h-pj-scroll">${pickerTree(ctx, opts)}</div>
${pickerFoot(opts.ticked || [])}
</div></div>`;
}

// ---------------------------------------------------------------- the board, built here from the shared card and column classes
const OPEN = ts => ts.filter(t => t.status !== "done");
function cardWithProject(ctx, t, { project = false, dept = false } = {}, { mobile = false } = {}) {
  const { k, ic } = helpers(ctx);
  const html = k.todoCard(t, { mobile });
  const slug = PROJECT_OF[t.id];
  if (!project && !dept) return html;
  if (!slug && !dept) return html;
  const d = placeBy(DEPT_OF(t.id));
  const parts = [dept ? esc(d.name) : "", slug && project ? esc(projName(d.slug, slug)) : ""].filter(Boolean).join(" · ");
  const line = `<p class="h-pline">${ic("folder", 12)}<span>${parts}</span></p>`;
  return html.replace('<div class="h-card__r1">', `${line}<div class="h-card__r1">`);
}

// Share gives a role on a department, so only a department's board has it. A project board has Copy link (spec FR-028).
function boardBody(ctx, { todos, title, sub, chip = "", wide = "project", menu = "", own = false, pmenu = false, keep = false, filters, expanded = false }) {
  const { k, ic } = helpers(ctx);
  const { data } = ctx;
  const { btn, sw, search } = k;
  const filt = (label, value) => `<button class="button button--tertiary button--sm h-filter" type="button"><span class="h-filter__k">${esc(label)}</span>${value ? `<span class="h-filter__v">${esc(value)}</span>` : ""}${ic("chevdown", 14)}</button>`;
  const fparts = (filters || data.board.filters).map(f => f.split(": "));
  const header = `<header class="h-boardhead">
<div class="h-boardhead__t"><h1 class="h-h1"><button class="h-switcher" type="button" aria-haspopup="tree" aria-expanded="${expanded}" aria-label="Board: ${esc(title)}. Switch board or project">${esc(title)}${ic("chevdown", 20)}</button></h1>${chip}
<p class="h-sub h-num">${sub}</p></div>
<div class="h-pagehead__a">${btn("Quick capture", { v: "tertiary", icon: ic("inbox", 16) })}${own ? btn("Copy link", { v: "tertiary", icon: ic("link", 16) }) : btn("Share", { v: "tertiary", icon: ic("share", 16) })}${pmenu ? btn("Project menu", { v: "tertiary", only: true, icon: ic("more", 16) }) : own ? "" : btn("Open in its own tab", { v: "tertiary", only: true, icon: ic("open", 16) })}${btn("New Todo", { v: "primary", icon: ic("plus", 16) })}</div>
</header>`;
  void keep;
  const bar = `<div class="h-filterbar" role="toolbar" aria-label="Filters">${fparts.map(([a, b]) => filt(a, b)).join("")}<button class="button button--tertiary button--sm h-filter" type="button">${ic("filter", 14)}<span>Filter</span>${ic("chevdown", 14)}</button><span class="h-grow"></span>${search("Search", { kb: "/", label: "Search Todos", cls: "h-filterbar__search" })}${sw(false, "Show sub-Todos", { visible: true })}</div>`;
  const cols = data.boardColumns.map(c => {
    const items = todos.filter(t => t.status === c.from);
    return `<section class="h-col" aria-label="${c.label}"><header class="h-col__head">${k.glyph(c.from, 16)}<h2 class="h-col__t">${c.label}</h2><span class="h-count">${items.length}</span><span class="h-grow"></span>${c.add ? btn("Add a Todo to " + c.label, { v: "ghost", only: true, icon: ic("plus", 16) }) : ""}</header>
<div class="h-col__list">${items.map(t => cardWithProject(ctx, t, wide === "project" ? { project: true } : wide === "both" ? { project: true, dept: true } : {})).join("")}</div></section>`;
  }).join("");
  const done = todos.filter(t => t.status === "done").length;
  const closed = `<button class="h-closed" type="button" aria-expanded="false" aria-label="Closed: ${done}. Expand into Done and Cancelled">${ic("chevron", 16)}<span class="h-closed__t">Closed · ${done}</span></button>`;
  return `<div class="h-page h-page--board h-intab h-pj">${header}${bar}<div class="h-board">${cols}${closed}</div>${menu}</div>`;
}

// A scope tab sits beside the Todos tab (spec FR-028): one tab per scope, named after it. The Todos tab keeps working.
function withScopeTab(ctx, html, title, icon = "folder") {
  const { k, ic } = helpers(ctx);
  void ic;
  const tab = k.tab({ kind: "app", title, icon, active: true, href: "#" }, { focused: true })
    .replace(`<span class="h-tl" aria-hidden="true">`, `<span class="h-tl" aria-hidden="true">`);
  const mark = '<div class="h-tab h-tab--app ';
  const first = html.indexOf(mark);
  const second = html.indexOf(mark, first + mark.length);
  return html.slice(0, second) + tab + html.slice(second);
}
const deptChip = (ctx, name, prefix) => {
  const { ic } = helpers(ctx);
  return `<span class="h-pj-dept-chip" aria-label="Department: ${esc(name)}">${ic("org", 12)}<span>${esc(name)}</span><span class="h-id">${prefix}</span></span>`;
};

// ================================================================ proj-picker
export function projPickerScreen(ctx) {
  const { data } = ctx;
  const todos = data.todos.filter(t => DEPT_OF(t.id) === "platform");
  const menu = pickerMenu(ctx, { current: "platform", unfolded: ["personal"], ticked: [] });
  const body1 = boardBody(ctx, { todos, title: "Platform", sub: `7 open · 1 blocked`, wide: "project", menu, expanded: true });
  return shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1 });
}

// ================================================================ proj-picker-several
export function projPickerSeveralScreen(ctx) {
  const { data } = ctx;
  const todos = data.todos.filter(t => DEPT_OF(t.id) === "platform");
  const menu = pickerMenu(ctx, { current: "platform", unfolded: ["support"], ticked: ["platform.integrations", "support.macros"] });
  const body1 = boardBody(ctx, { todos, title: "Platform", sub: `7 open · 1 blocked`, wide: "project", menu, expanded: true });
  return shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1 });
}

// ================================================================ proj-board: one project
export function projBoardScreen(ctx) {
  const { data } = ctx;
  const todos = data.todos.filter(t => PROJECT_OF[t.id] === "integrations");
  const body1 = boardBody(ctx, { todos, title: "Integrations", chip: deptChip(ctx, "Platform", "PLT"), sub: `4 open · 1 blocked`, wide: "none", own: true, pmenu: true });
  return withScopeTab(ctx, shell(ctx, { rail: "todos", a1: "scope", focus: 1, label1: "Integrations board", body1 }), "Integrations");
}

// ================================================================ proj-board-several: two projects, two departments
export function projBoardSeveralScreen(ctx) {
  const { data } = ctx;
  const todos = data.todos.filter(t => ["integrations", "macros"].includes(PROJECT_OF[t.id]));
  const body1 = boardBody(ctx, { todos, title: "Integrations + Macros", sub: `5 open · 1 blocked`, wide: "both", own: true });
  return withScopeTab(ctx, shell(ctx, { rail: "todos", a1: "scope", focus: 1, label1: "Integrations and Macros board", body1 }), "Integrations + Macros", "layers");
}

// ================================================================ proj-new: the New project dialog over the board
export function projNewScreen(ctx) {
  const { data } = ctx;
  const { k, ic } = helpers(ctx);
  const todos = data.todos.filter(t => DEPT_OF(t.id) === "platform");
  const behind = shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1: boardBody(ctx, { todos, title: "Platform", sub: `7 open · 1 blocked`, wide: "project" }) });
  const name = "Billing";
  const dlg = `<div class="modal__backdrop modal__backdrop--opaque h-pj-back"><div class="h-pj-dlg" role="dialog" aria-modal="true" aria-labelledby="pj-new-t" aria-describedby="pj-new-d">
<header class="h-pj-dlg__h"><div><h2 class="h-h2" id="pj-new-t">New project</h2><p class="h-sub" id="pj-new-d">A project groups Todos inside one department. Everyone who can see the department can see it.</p></div>${k.btn("Close", { v: "ghost", only: true, icon: ic("x", 16) })}</header>
<div class="h-pj-dlg__b">
<div class="h-pj-fld"><label class="h-pj-fld__l" for="pj-name">Name</label><input id="pj-name" class="input input--secondary" type="text" value="${name}" maxlength="80" aria-describedby="pj-name-h"><p class="h-pj-fld__h" id="pj-name-h"><span>Not used by another project in Platform.</span><span class="h-num">${name.length} / 80</span></p></div>
<div class="h-pj-fld"><label class="h-pj-fld__l" for="pj-desc">Description <span class="h-pj-optional">Optional</span></label><textarea id="pj-desc" class="textarea textarea--secondary" rows="3" aria-describedby="pj-desc-h">Invoices, refunds and the monthly statement run.</textarea><p class="h-pj-fld__h" id="pj-desc-h">An employee started on one of its Todos is told this.</p></div>
<div class="h-pj-fld"><span class="h-pj-fld__l" id="pj-dept-l">Department</span><div class="select"><button class="select__trigger h-pj-sel" type="button" aria-haspopup="listbox" aria-labelledby="pj-dept-l pj-dept-v"><span class="select__value" id="pj-dept-v"><span class="h-id">PLT</span> Platform</span><span class="select__indicator">${ic("chevdown", 16)}</span></button></div><p class="h-pj-fld__h">Only departments you manage are listed. A project stays in its department.</p></div>
</div>
<footer class="h-pj-dlg__f">${k.btn("Cancel", { v: "tertiary", sm: false })}${k.btn("Create project", { v: "primary", sm: false })}</footer>
</div></div>`;
  return `<div class="h-behind" aria-hidden="true" inert>${behind}</div>${dlg}`;
}

// ================================================================ proj-todo: the Project row and its picker
export function projTodoScreen(ctx) {
  const t = todoParts(ctx);
  const { ic } = helpers(ctx);
  const deptRe = /<div class="h-prop"><dt>Department<\/dt>.*?<\/dd><\/div>/s;
  const deptRow = (t.side.match(deptRe) || [""])[0];
  const rows = `${deptRow}<div class="h-prop"><dt>Project</dt><dd><button class="h-pj-field is-open" type="button" aria-haspopup="listbox" aria-expanded="true" aria-label="Project: Exports. Change project">${ic("folder", 14)}<span>Exports</span>${ic("chevdown", 14)}</button></dd></div><div class="h-prop"><dt>Labels</dt>`;
  const side = t.side.replace(deptRe, "").replace('<div class="h-prop"><dt>Labels</dt>', rows);
  const opt = (label, { on = false, n = "" } = {}) => `<li><button class="h-pj-opt ${on ? "is-on" : ""}" role="option" aria-selected="${on}" type="button"><span class="h-pj-opt__c">${on ? ic("check", 16) : ""}</span><span class="h-pj-name">${esc(label)}</span>${on ? `<span class="h-pj-curt">Current</span>` : ""}<span class="h-pj-n h-num">${n}</span></button></li>`;
  const pop = `<div class="h-pj-pop popover" role="dialog" aria-label="Project for PLT-214"><div class="popover__dialog">
<p class="h-pj-pop__h">Project in Platform</p>
<ul class="h-pj-opts" role="listbox" aria-label="Projects in Platform">${opt("No project", { n: 1 })}${opt("Exports", { on: true, n: 1 })}${opt("Integrations", { n: 4 })}${opt("Audit log", { n: 1 })}</ul>
<div class="h-lmenu__sep" role="separator"></div>
<button class="h-pj-optnew" type="button">${ic("plus", 14)}<span>New project in Platform</span></button>
<p class="h-pj-pop__f">Its 5 sub-Todos follow this Todo.</p>
</div></div>`;
  const body1 = `<div class="h-todopage h-todotab h-pj-todo">${t.crumbs}<div class="h-todopage__body"><div class="h-todomain"><div class="h-todomain__scroll">${t.head("md")}${t.tabs("activity")}${t.activity}</div>${t.composer}</div>${side}</div>${pop}</div>`;
  return shell(ctx, { rail: "todos", a1: "todo", focus: 1, label1: ctx.data.todoDetail.id, body1 });
}

// ================================================================ phone
function mBoardBase(ctx, { title, dept, sub, overlay = "", scope = "integrations" }) {
  const { k, ic } = helpers(ctx);
  const { data } = ctx;
  const todos = scope === "platform" ? data.todos.filter(t => DEPT_OF(t.id) === "platform") : data.todos.filter(t => PROJECT_OF[t.id] === scope);
  const cols = data.boardColumns.map(c => {
    const items = todos.filter(t => t.status === c.from);
    return `<section class="h-mcol" aria-label="${c.label}"><header class="h-col__head">${k.glyph(c.from, 16)}<h2 class="h-col__t">${c.label}</h2><span class="h-count">${items.length}</span></header><div class="h-mcol__list">${items.map(t => cardWithProject(ctx, t, scope === "platform" ? { project: true } : {}, { mobile: true })).join("")}</div></section>`;
  }).join("");
  return `<div class="h-m h-m--board h-m--proj">
<header class="h-mhead"><h1 class="h-mtitle"><button class="h-switcher h-switcher--m" type="button" aria-haspopup="dialog" aria-label="Board: ${esc(title)}, in ${esc(dept)}. Switch board or project">${esc(title)}${ic("chevdown", 22)}</button></h1>
<p class="h-pj-msub">${dept ? `<span class="h-pj-dept-chip">${ic("org", 12)}<span>${esc(dept)}</span><span class="h-id">PLT</span></span>` : ""}<span class="h-sub h-num">${sub}</span></p>
<div class="h-mhead__row">${k.btn("Filters", { v: "tertiary", icon: ic("filter", 16) })}${scope === "platform" ? "" : k.btn("Copy link", { v: "tertiary", only: true, icon: ic("link", 16) })}<span class="h-grow"></span>${k.tabs([{ label: "Board", selected: true }, { label: "List" }], { label: "Layout" })}</div>
<div class="h-coldots" role="tablist" aria-label="Columns">${data.boardColumns.map((c, i) => `<button class="h-coldot ${i === 0 ? "is-on" : ""}" role="tab" type="button" aria-selected="${i === 0}" aria-label="${c.label}"></button>`).join("")}</div></header>
<main class="h-mcols">${cols}</main>
<button class="button button--primary button--icon-only h-fab" type="button" aria-label="New Todo in Integrations">${ic("plus", 24)}</button>
${k.tabBar("todos")}
${overlay}
</div>`;
}
export function mProjBoardScreen(ctx) {
  return mBoardBase(ctx, { title: "Integrations", dept: "Platform", sub: "4 open · 1 blocked" });
}
export function mProjPickerScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const ticked = ["platform.integrations", "platform.exports"];
  const sheet = `<div class="h-pj-sheetwrap"><div class="h-pj-scrim" aria-hidden="true"></div>
<section class="h-pj-sheet" role="dialog" aria-modal="true" aria-label="Boards and projects"><span class="h-pj-grab" aria-hidden="true"></span>
<header class="h-pj-sheet__h"><h2 class="h-h3">Boards and projects</h2>${k.btn("Close", { v: "ghost", only: true, icon: ic("x", 20) })}</header>
<div class="h-pj-find">${k.search("Find a board or project", { label: "Find a board or project" })}</div>
<div class="h-pj-scroll">${pickerTree(ctx, { current: "platform", unfolded: [], ticked })}</div>
${pickerFoot(ticked)}
</section></div>`;
  return mBoardBase(ctx, { title: "Platform", dept: "", sub: "7 open · 1 blocked", overlay: sheet, scope: "platform" });
}

const css = px(String.raw`
/* ============ projects: the picker (a tree with check boxes) ============ */
.h-pj{position:relative}
.h-pj .h-switcher{white-space:nowrap}
.h-pj .h-sub{white-space:nowrap}
.h-pj-menu{position:absolute;z-index:8;top:54px;left:var(--s5);width:372px;max-height:calc(100vh - 130px);display:flex;flex-direction:column;color:var(--foreground)}
.h-pj-menu .popover__dialog{display:flex;flex-direction:column;min-height:0;padding:0;overflow:hidden;max-height:100%}
.h-pj-find{padding:var(--s2) var(--s2) 0}
.h-pj-find .search-field{width:100%}
.h-pj-scroll{flex:1;min-height:0;overflow:auto;padding:var(--s1) var(--s2) var(--s2)}
.h-pj-lbl{padding:var(--s2) var(--s2) var(--s1);font-size:11px;line-height:1rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-2)}
.h-pj-sep{height:1px;margin:var(--s1) 0;background:var(--separator)}
.h-pj-row{display:flex;align-items:center;min-height:32px;border-radius:var(--r-sm);position:relative}
.h-pj-row:hover{background:var(--hover)}
.h-pj-row.is-ticked{background:var(--accent-soft)}
.h-pj-row.is-cur .h-pj-name{font-weight:600}
.h-pj-fold{flex:none;width:28px;height:32px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:var(--r-sm);background:none;color:var(--ink-2);cursor:pointer}
.h-pj-fold:hover{background:var(--hover)}
.h-pj-fold--gap{pointer-events:none}
.h-pj-tick{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:32px;cursor:pointer}
.h-pj-tickgap{flex:none;width:28px}
.h-pj-tick .checkbox__control{--border-width-field:1.5px;--field-border:var(--muted)}
.h-pj-main{flex:1;min-width:0;display:flex;align-items:center;gap:var(--s2);height:32px;padding:0 var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;color:var(--foreground);text-align:left;cursor:pointer}
.h-pj-main:hover{background:var(--hover)}
.h-pj-pre{flex:none;width:32px}
.h-pj-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-pj-n{margin-left:auto;font-size:var(--fs-xs);color:var(--ink-2)}
/* a project sits beneath its department: its tick box starts under the prefix, its name under the name */
.h-pj-kids .h-pj-fold--gap{width:68px}
.h-pj-row--proj.is-none .h-pj-name{color:var(--ink-2);font-style:italic}
.h-pj-lensic{flex:none;display:inline-flex;justify-content:center;width:28px;color:var(--ink-2)}
.h-pj-row--lens .h-pj-main{padding-left:0;gap:0}
.h-pj-row--lens .h-pj-name{margin-left:48px}
.h-pj-row--lens .h-pj-note{flex:none;font-size:var(--fs-xs);color:var(--ink-2)}
.h-pj-sheet .h-pj-note{display:none}
.h-pj-hint{margin-left:auto}
.h-pj-newbtn{padding-left:0;gap:0}
.h-pj-plus{flex:none;display:inline-flex;justify-content:center;width:28px}
.h-pj-newbtn .h-pj-name{margin-left:var(--s2)}
.h-pj-attn{margin-left:auto;display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--warning);color:var(--warning-foreground);font-size:11px;font-weight:600}
.h-pj-note{flex:none;font-size:var(--fs-xs);color:var(--ink-2)}
.h-pj-sheet .h-pj-note{display:none}
.h-pj-hint{margin-left:auto;font-size:var(--fs-xs);color:var(--ink-2)}
.h-pj-cur{display:inline-flex;align-items:center;gap:2px;color:var(--accent-soft-foreground);flex:none}
.h-pj-curt{font-size:11px;font-weight:600;color:var(--accent-soft-foreground)}
.h-pj-priv{display:inline-flex;align-items:center;gap:4px;flex:none;height:20px;padding:0 8px 0 6px;border-radius:10px;background:var(--default);color:var(--default-foreground);font-size:11px;font-weight:600}
.h-pj-row--new .h-pj-main{color:var(--accent-soft-foreground);font-weight:500}
.h-pj-row--new .ic{color:var(--accent-soft-foreground)}
.h-pj-foot{padding:var(--s3);border-top:1px solid var(--separator);background:var(--surface-secondary);display:flex;flex-direction:column;gap:var(--s2)}
.h-pj-foot__r{display:flex;align-items:center;gap:var(--s2)}
.h-pj-foot__t{font-size:.8125rem;color:var(--foreground)}
.h-pj-foot__h{font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
/* the department beside a project's title */
.h-pj-dept-chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px 0 8px;border-radius:12px;background:var(--default);color:var(--default-foreground);font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.h-pj-dept-chip .h-id{color:var(--ink-2)}
/* a card names its project (and department) in text */
.h-pline{display:flex;align-items:flex-start;gap:6px;font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2);min-width:0}
.h-pline .ic{margin-top:2px}
/* New project dialog */
.h-pj-back{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center}
.h-pj-dlg{width:480px;display:flex;flex-direction:column;gap:var(--s5);padding:var(--s6);border-radius:var(--r-xl);background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow)}
.h-pj-dlg__h{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s3)}
.h-pj-dlg__h .h-sub{margin-top:var(--s1)}
.h-pj-dlg__b{display:flex;flex-direction:column;gap:var(--s4)}
.h-pj-dlg__f{display:flex;justify-content:flex-end;gap:var(--s2)}
.h-pj-fld{display:flex;flex-direction:column;gap:6px;min-width:0}
.h-pj-fld__l{font-size:.8125rem;font-weight:600;line-height:1.25rem}
.h-pj-optional{font-weight:400;color:var(--ink-2);margin-left:var(--s1)}
.h-pj-fld__h{display:flex;justify-content:space-between;gap:var(--s3);font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-pj-fld .input,.h-pj-fld .textarea{width:100%}
.h-pj-sel{width:100%;justify-content:space-between}
.h-pj-sel .select__value{display:inline-flex;gap:var(--s2);align-items:center}
/* Todo page: Project row and its picker */
.h-pj-todo{position:relative}
.h-pj-field{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 var(--s2);border:1px solid var(--separator);border-radius:var(--r-sm);background:var(--surface);font:inherit;font-size:.8125rem;color:var(--foreground);cursor:pointer;max-width:100%}
.h-pj-field .ic{color:var(--ink-2)}
.h-pj-field:hover,.h-pj-field.is-open{background:var(--hover)}
.h-pj-pop{position:absolute;z-index:8;right:var(--s3);top:288px;width:244px;color:var(--foreground)}
.h-pj-pop .popover__dialog{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3)}
.h-pj-pop__h{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2)}
.h-pj-pop__f{font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-pj-opts{display:flex;flex-direction:column;gap:2px}
.h-pj-opt{display:flex;align-items:center;gap:var(--s2);width:100%;min-height:32px;padding:0 var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;color:var(--foreground);text-align:left;cursor:pointer;margin:0}
.h-pj-opt:hover{background:var(--hover)}
.h-pj-opt.is-on{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-pj-opt__c{flex:none;width:16px;display:inline-flex}
.h-pj-optnew{display:flex;align-items:center;gap:var(--s2);min-height:32px;padding:0 var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;font-weight:500;color:var(--accent-soft-foreground);cursor:pointer}
.h-pj-optnew:hover{background:var(--hover)}
/* phone: board header and the sheet */
.h-pj-msub{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap;padding:0 var(--s1)}
.h-m--proj{position:relative}
.h-pj-sheetwrap{position:absolute;inset:0;z-index:30}
.h-pj-scrim{position:absolute;inset:0;background:color-mix(in oklab,var(--foreground) 45%,transparent)}
[data-theme="dark"] .h-pj-scrim{background:color-mix(in oklab,var(--background) 75%,transparent)}
.h-pj-sheet{position:absolute;left:0;right:0;bottom:0;max-height:88%;display:flex;flex-direction:column;border-radius:var(--r-xl) var(--r-xl) 0 0;background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow);overflow:hidden}
.h-pj-grab{align-self:center;width:36px;height:4px;margin:var(--s2) 0 var(--s1);border-radius:2px;background:var(--separator)}
.h-pj-sheet__h{display:flex;align-items:center;justify-content:space-between;padding:0 var(--s2) 0 var(--s4)}
.h-pj-sheet .h-pj-find{padding:var(--s1) var(--s3) var(--s2)}
.h-pj-sheet .h-pj-find .search-field__input{min-height:44px}
.h-pj-sheet .h-pj-scroll{padding:0 var(--s2) var(--s2)}
.h-pj-sheet .h-pj-row,.h-pj-sheet .h-pj-main,.h-pj-sheet .h-pj-fold,.h-pj-sheet .h-pj-tick{min-height:44px;height:44px}
.h-pj-sheet .h-pj-fold,.h-pj-sheet .h-pj-tick,.h-pj-sheet .h-pj-tickgap{width:44px}
.h-pj-sheet .h-pj-kids .h-pj-fold--gap{width:84px}
.h-pj-sheet .h-pj-lensic,.h-pj-sheet .h-pj-plus{width:44px}
.h-pj-sheet .h-pj-foot__t{flex:1}
.h-pj-sheet .h-pj-foot .button--primary{order:3;flex:1 1 100%}
.h-pj-sheet .h-pj-main{font-size:.9375rem}
.h-pj-sheet .h-pj-foot .button{min-height:44px}
.h-pj-sheet .h-pj-foot{padding-bottom:var(--s5)}
.h-pj-sheet .h-pj-foot__r{flex-wrap:wrap}
`);

// index.mjs only gains lines (the calendar branch edits it too), so these screens carry their own <style>.
const STYLE = `<style>${css}</style>`;
const own = fn => ctx => STYLE + fn(ctx);
export const screens = {
  "proj-picker": own(projPickerScreen),
  "proj-picker-several": own(projPickerSeveralScreen),
  "proj-board": own(projBoardScreen),
  "proj-board-several": own(projBoardSeveralScreen),
  "proj-new": own(projNewScreen),
  "proj-todo": own(projTodoScreen),
  "m-proj-picker": own(mProjPickerScreen),
  "m-proj-board": own(mProjBoardScreen),
};
