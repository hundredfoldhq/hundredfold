import { kit, esc } from "./kit.mjs";
import { shell } from "./shell.mjs";
import { chatParts } from "./chat.mjs";

// ================================================================ board
export function boardParts(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, btn, chip, sw, search } = k;
  const B = data.board;
  const open = data.todos.filter(t => t.status !== "done");
  const filt = (label, value) => `<button class="button button--tertiary button--sm h-filter" type="button"><span class="h-filter__k">${esc(label)}</span>${value ? `<span class="h-filter__v">${esc(value)}</span>` : ""}${ic("chevdown", 14)}</button>`;
  const fparts = B.filters.map(f => f.split(": "));

  const header = `<header class="h-boardhead">
<div class="h-boardhead__t"><h1 class="h-h1"><button class="h-switcher" type="button" aria-haspopup="menu" aria-label="Board: ${B.name}. Switch board">${B.name}${ic("chevdown", 20)}</button></h1>
<a class="h-attn" href="#" aria-label="Attention: ${B.attentionBadge} Todos">${ic("alert", 14)}<span>Attention</span><span class="h-attn__n">${B.attentionBadge}</span></a>
<p class="h-sub h-num">${B.open} open · ${B.blocked} blocked</p></div>
<div class="h-pagehead__a">${btn("Quick capture", { v: "tertiary", icon: ic("inbox", 16) })}${btn("Share", { v: "tertiary", icon: ic("share", 16) })}${btn("New Todo", { v: "primary", icon: ic("plus", 16) })}</div>
</header>`;
  const filters = `<div class="h-filterbar" role="toolbar" aria-label="Filters">
${fparts.map(([a, b]) => filt(a, b)).join("")}
<button class="button button--tertiary button--sm h-filter" type="button">${ic("filter", 14)}<span>Filter</span>${ic("chevdown", 14)}</button>
<span class="h-grow"></span>
${search("Search", { kb: "/", label: "Search Todos", cls: "h-filterbar__search" })}
${sw(B.showSubTodos, "Show sub-Todos", { visible: true })}
</div>`;
  const S = B.sprint;
  const sprint = `<section class="h-sprint" aria-label="Sprint">${ic("layers", 16)}<strong>${S.name}</strong><span class="h-sprint__d h-num">${S.dates}</span><span class="h-sprint__g">${esc(S.goal)}</span><span class="h-grow"></span><span class="h-sprint__n h-num">${S.open} open</span>${btn(S.action, { v: "secondary" })}</section>`;

  const cols = data.boardColumns.map(c => {
    const items = data.todos.filter(t => t.status === c.from);
    return `<section class="h-col" aria-label="${c.label}"><header class="h-col__head">${k.glyph(c.from, 16)}<h2 class="h-col__t">${c.label}</h2><span class="h-count">${items.length}</span><span class="h-grow"></span>${c.add ? btn("Add a Todo to " + c.label, { v: "ghost", only: true, icon: ic("plus", 16) }) : ""}</header>
<div class="h-col__list">${items.map(t => k.todoCard(t)).join("")}</div></section>`;
  }).join("");
  const closed = `<button class="h-closed" type="button" aria-expanded="false" aria-label="${data.closedRail.label}: ${data.closedRail.count}. Expand into Done and Cancelled">${ic("chevron", 16)}<span class="h-closed__t">${data.closedRail.label} · ${data.closedRail.count}</span></button>`;
  const board = `<div class="h-board">${cols}${closed}</div>`;
  return { k, header, filters, sprint, board, open };
}

export function boardScreen(ctx) {
  const b = boardParts(ctx);
  return shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1: `<div class="h-page h-page--board h-intab">${b.header}${b.filters}${b.sprint}${b.board}</div>` });
}

// ================================================================ todo detail (page and pane)
// Sample times for session events (the frozen data gives sessions without dates): reported as a data gap.
const SESSION_WHEN = ["Dec 9, 14:05", "Dec 13, 11:20", "Dec 12, 18:10"];
export function todoParts(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const T = data.todoDetail, E = data.todoExtra, SC = data.todoSchedule[T.id];
  const { ic, btn, chip, P, D, emo } = k;
  const iconBtn = (label, icon) => btn(label, { v: "ghost", only: true, icon: ic(icon, 16) });

  const crumbs = `<div class="h-crumbbar"><nav class="h-crumbs" aria-label="Breadcrumb"><a href="${ctx.href("board")}">${E.crumbs[0]}</a>${ic("chevron", 14)}<span aria-current="page" class="h-id">${T.id}</span></nav>
<div class="h-crumbbar__a">${iconBtn("Copy ID", "copy")}${iconBtn("Copy link", "link")}${btn("Keep", { v: "ghost", icon: ic("keep", 16) })}${iconBtn("More actions", "more")}</div></div>`;
  const personChip = (id, role) => `<span class="chip chip--sm chip--default chip--soft h-pchip" title="${role}: ${esc(P[id].name)}">${k.circle(id, role + ": " + P[id].name)}<span class="chip__label">${k.first(id)}</span></span>`;
  const chips = `<div class="h-chips">${k.stateChip("executing", E.statusElapsed, false)}
<span class="chip chip--default chip--soft h-pchip">${k.bars(T.priority)}<span class="chip__label">${k.PRIO[T.priority]}</span></span>
${personChip(E.agent, "Agent")}${personChip(E.person, "Person")}${T.labels.map(l => `<span class="chip chip--sm chip--default chip--soft"><i aria-hidden="true" class="h-label__dot h-label__dot--${l}"></i><span class="chip__label">${l}</span></span>`).join("")}</div>`;
  const head = (size = "lg") => `<div class="h-todohead h-todohead--${size}"><h1 class="${size === "lg" ? "h-h1" : "h-h2"}">${esc(T.title)}</h1>${chips}</div>`;
  // v4.1: ONE tab row (Overview · Comments · Activity · Sub-tasks · Sessions · Files); no filter bar.
  const TABS = data.todoTabsV41;
  const tabs = active => `<div class="h-todotabs">${k.tabs(TABS.map(t => ({ label: t.label, count: t.count, selected: t.id === active })), { secondary: true, label: "Todo sections" })}</div>`;

  const acc = T.acceptance, doneN = acc.filter(a => a.done).length;
  const files = (mobile = false) => `<ul class="h-files">${E.attachments.map(f => { const img = f.name.endsWith(".png"); return `<li><a class="h-file" href="${img ? ctx.href(mobile ? "m-viewer" : "viewer") : "#"}" ${img ? `aria-label="Open ${esc(f.name)} in a tab"` : ""}>${ic(img ? "image" : "file", 16)}<span class="h-file__n h-mono">${esc(f.name)}</span><span class="h-file__s h-num">${f.size}</span></a></li>`; }).join("")}</ul>`;
  const overview = `<div class="h-overview">
<section class="h-sec"><h2 class="h-h3">Summary</h2><p class="h-body">${esc(T.summary)}</p></section>
${T.sections.map(s => `<section class="h-sec"><h2 class="h-h3">${s.h}</h2><p class="h-body">${esc(s.p)}</p></section>`).join("")}
<section class="h-sec"><div class="h-sec__head"><h2 class="h-h3">Acceptance</h2><span class="h-sub h-num">${doneN} of ${acc.length} done</span></div><div class="h-checks">${acc.map(a => k.check(a.done, a.t)).join("")}</div></section>
<section class="h-sec"><h2 class="h-h3">Attachments</h2>${files()}</section>
</div>`;

  // ---------- Activity: filter tabs + one interleaved stream ----------
  const TL = T.timeline, H = data.todoHistory;
  const who = id => `<span class="h-who">${k.circle(id, P[id].name)}<span>${P[id].name}</span></span>`;
  const comment = (e, { reply = false } = {}) => `<li class="h-cmt ${reply ? "h-cmt--reply" : ""}" data-k="comments">${emo(e.who, "sm")}<div class="h-cmt__b"><p class="h-cmt__h"><strong>${k.first(e.who)}</strong><span class="h-when">${e.when}</span></p><p class="h-cmt__t">${esc(e.text)}</p><p class="h-cmt__a"><button class="h-link" type="button">Reply</button><button class="h-link" type="button">Edit</button></p></div></li>`;
  const STVAL = { "To do": "backlog", "In progress": "executing" };
  const val = (field, v, old) => {
    if (field === "Status" && STVAL[v]) return `<span class="h-hv ${old ? "h-hv--old" : ""}">${ic(k.ST[STVAL[v]].icon, 12)}<span>${esc(v)}</span></span>`;
    if (field === "Label") return `<span class="h-hv"><i aria-hidden="true" class="h-label__dot h-label__dot--${v}"></i><span>${esc(v)}</span></span>`;
    if (field === "Priority") return `<span class="h-hv ${old ? "h-hv--old" : ""}">${k.bars(k.PRIO.indexOf(v))}<span>${esc(v)}</span></span>`;
    return `<span class="h-hv ${old ? "h-hv--old" : ""}">${esc(v)}</span>`;
  };
  const hist = h => {
    const verb = h.field === "Created" ? `created it in` : h.field === "Label" ? `added label` : `changed <strong>${h.field.toLowerCase()}</strong>`;
    const change = h.field === "Created" || h.field === "Label" ? val(h.field === "Created" ? "Status" : h.field, h.to)
      : `${h.from && h.from !== "—" && h.from !== "None" ? `${val(h.field, h.from, true)}<span class="h-sr"> to </span>${ic("arrowRight", 12, 'class="ic h-hist__arr"')}` : `<span class="h-hv h-hv--old h-hv--none">${h.from === "None" ? "None" : "Not set"}</span>${ic("arrowRight", 12, 'class="ic h-hist__arr"')}`}${val(h.field, h.to)}`;
    return `<li class="h-hist" data-k="history">${k.circle(h.who, P[h.who].name)}<p class="h-hist__t"><strong>${k.first(h.who)}</strong> ${verb} ${change}</p><span class="h-when">${h.when}</span></li>`;
  };
  // Runs read as plain lines in the Activity feed (v4.1): never numbered run cards.
  const RL = data.runLines;
  const handoff = r => `<dl class="h-handoff">${Object.entries(r.handoff).map(([kk, v]) => `<div><dt>${kk === "Residual risk" ? `<span class="h-st h-st--warning">${ic("warn", 12)}</span>` : kk === "Verified" ? `<span class="h-st h-st--success">${ic("check", 12)}</span>` : `<span class="h-st h-st--muted">${ic("edit", 12)}</span>`}${kk}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
  const runLine = (l, i) => {
    const live = /Running/.test(l.text);
    const [what, state] = l.text.split(" · ");
    return `<li class="h-runline ${live ? "is-live" : ""}" data-k="runs">${emo(l.who, "sm")}<div class="h-runline__b"><p class="h-runline__t"><span>${esc(what)}</span>${live ? chip(state, { tone: "accent", icon: k.spinner("accent", "Running") }) : chip(state, { tone: "success", icon: ic("done", 12) })}<span class="h-when">${esc(l.when)}</span></p>
${live ? `<p class="h-run__now">${ic("edit", 14)}<span>Editing <code class="h-code">src/export/stream.ts</code></span><span class="h-grow"></span><a class="h-link" href="${ctx.href("chat")}">Open session</a></p>` : l.handoff ? handoff(E.runs[0]) : ""}</div></li>`;
  };
  const SESS = E.sessions;
  const sessRow = (s, i) => `<li class="h-sev" data-k="sessions">${emo(s.who, "sm")}<p class="h-sev__t"><strong>${k.first(s.who)}</strong> ${s.depth ? "joined as a sub-session" : "started a session"} <span class="h-sev__n">${esc(s.title)}</span>${s.badge ? chip(s.badge, { tone: "default", cls: "h-badge" }) : ""}</p>${s.state === "Working" ? chip("Working", { tone: "accent", icon: k.spinner("accent", "Working") }) : chip("Finished", { tone: "success", icon: ic("done", 12) })}<span class="h-when">${SESSION_WHEN[i]}</span></li>`;
  // Activity = field-change history + run lines, by time (Dec 9 … Dec 13).
  const activity = `<ol class="h-stream h-stream--activity" aria-label="Activity">
${hist(H[0])}${hist(H[1])}${hist(H[2])}${hist(H[3])}${hist(H[4])}${runLine(RL[0], 0)}${hist(H[5])}${hist(H[6])}${runLine(RL[1], 1)}
</ol>`;
  const stream = activity;
  // the Comments tab's own stream (not the active tab on any mocked screen)
  const comments = `<ol class="h-stream" aria-label="Comments">${comment(TL[0])}${comment(TL[2])}${comment(TL[3])}${comment(TL[4])}${comment(TL[5], { reply: true })}</ol>`;
  void sessRow;
  const composer = `<form class="h-cmtbox" onsubmit="return false">${btn("Attach", { v: "ghost", only: true, icon: ic("paperclip", 16) })}<input class="h-cmtbox__in" type="text" placeholder="${esc(E.composerHint.split(" ")[0])}" aria-label="Comment"><span class="h-cmthint" aria-label="Shift and Return for a new line"><kbd class="kbd h-kbd h-keys" aria-hidden="true"><span class="kbd__content">⇧${ic("enter", 12)}</span></kbd><span aria-hidden="true">for a new line</span></span>${btn("Comment", { v: "primary" })}</form>`;

  // ---------- right rail (260px): v3 groups + Schedule ----------
  const row = (label, html) => `<div class="h-prop"><dt>${label}</dt><dd>${html}</dd></div>`;
  const sessIcon = { Working: k.spinner("accent", "Working"), Finished: `<span class="h-st h-st--success" role="img" aria-label="Finished">${ic("done", 14)}</span>` };
  const pct = Math.round((4 + 10 / 60) / 6 * 100);
  const schedule = `<section class="h-rsec" aria-label="Schedule"><div class="h-rsec__hr"><h2 class="h-rsec__h">Schedule</h2><span class="h-rsec__x">${ic("calendar", 12)}Not auto-scheduled</span></div>
<div class="h-prog"><p class="h-prog__t"><strong class="h-num">${SC.progress}</strong><span class="h-num"> of ${SC.estimate}</span><span class="h-prog__r h-num">${SC.remaining} left</span></p>${k.meter("Progress", pct, { hideLabel: true })}</div>
<dl class="h-props">${row("Estimate", `<span class="h-num">${SC.estimate}</span>`)}${row("Min chunk", `<span class="h-num">${SC.minChunk}</span>`)}${row("Deadline", `<span class="h-dl">${SC.deadline}<span class="h-dl__k">${SC.hard ? "Hard" : "Soft"}</span></span>`)}</dl>
${btn("Add to calendar", { v: "secondary", icon: ic("calendar", 14), cls: "h-railbtn" })}</section>`;
  const labels = `<div class="h-chips">${T.labels.map(l => `<span class="chip chip--sm chip--default chip--soft"><i aria-hidden="true" class="h-label__dot h-label__dot--${l}"></i><span class="chip__label">${l}</span></span>`).join("")}${btn("Add label", { v: "ghost", only: true, icon: ic("plus", 14), cls: "h-tiny" })}</div>`;
  // v4.1 rail: properties only. Nothing that has its own tab (sessions, files, sub-tasks, comments, activity) repeats here.
  const side = `<aside class="h-todorail" aria-label="Todo properties">
<section class="h-rsec"><h2 class="h-rsec__h">Properties</h2><dl class="h-props">${row("Status", k.stateChip("executing"))}${row("Priority", `<span class="h-who">${k.bars(T.priority)}<span>${k.PRIO[T.priority]}</span></span>`)}${row("Agent", who(E.agent))}${row("Person", who(E.person))}${row("Labels", labels)}</dl></section>
<section class="h-rsec h-held"><p class="h-held__t">${emo(E.dispatch.heldBy, "sm")}<span>Held by <strong>${k.first(E.dispatch.heldBy)}</strong></span></p><div class="h-held__a">${btn("Open", { v: "secondary", icon: ic("open", 14) })}${btn("Detach", { v: "tertiary" })}</div>
<div class="h-held__sw">${k.sw(E.autoStart, "Auto-start", { visible: true })}<button class="h-link h-dlater" type="button" aria-haspopup="dialog">${ic("clock", 14)}Dispatch later…</button></div></section>
${schedule}
<section class="h-rsec"><h2 class="h-rsec__h">Dates and spend</h2><dl class="h-props">${row("Start", '<span class="h-quiet">Not set</span>')}${row("Due", SC.deadline)}${row("Created", `<span class="h-who">${k.circle(T.creator, P[T.creator].name)}<span>${k.first(T.creator)} · Dec 9</span></span>`)}${row("Sprint", T.sprint)}${row("Department", D[T.dept].name)}${row("Spend", `<span class="h-num">${E.spend}</span>`)}</dl></section>
</aside>`;
  return { k, crumbs, head, tabs, overview, activity, comments, stream, composer, side, files, chips };
}

export function todoScreen(ctx) {
  const t = todoParts(ctx);
  // v4.1: the PLT-214 Todo tab leads its group in pane 1 (two thirds), so the properties rail sits beside the feed.
  const body1 = `<div class="h-todopage h-todotab">${t.crumbs}<div class="h-todopage__body"><div class="h-todomain"><div class="h-todomain__scroll">${t.head("md")}${t.tabs("activity")}${t.activity}</div>${t.composer}</div>${t.side}</div></div>`;
  return shell(ctx, { rail: "todos", a1: "todo", focus: 1, label1: ctx.data.todoDetail.id, body1 });
}

// ================================================================ mobile Todo (PLT-214)
export function mTodoScreen(ctx) {
  const t = todoParts(ctx);
  const k = t.k;
  const { data } = ctx;
  const { ic, btn } = k;
  const T = data.todoDetail;
  return `<div class="h-m h-m--todo">
<header class="h-mnav h-mnav--todo"><a class="h-mback" href="${ctx.href("m-board")}" aria-label="Back to Todos">${ic("back", 22)}<span>Todos</span></a><span class="h-mnav__id h-mono">${T.id}</span>${btn("Copy link", { v: "ghost", only: true, icon: ic("link", 20) })}${btn("More actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>
<main class="h-mtodo"><div class="h-mtodo__head"><h1 class="h-mtodo__t">${esc(T.title)}</h1>${t.chips}</div>
<div class="h-mtabs-sc">${t.tabs("activity")}</div>
<ul class="h-matt" aria-label="Attachments">${[...data.todoExtra.attachments].reverse().map(f => { const img = f.name.endsWith(".png"); return `<li><a class="h-matt__r" href="${img ? ctx.href("m-viewer") : "#"}" ${img ? `aria-label="Open ${esc(f.name)}, ${f.size}"` : ""}>${ic(img ? "image" : "file", 18)}<span class="h-mono h-matt__n">${esc(f.name)}</span><span class="h-num h-matt__s">${f.size}</span>${ic("chevron", 16)}</a></li>`; }).join("")}</ul>
${t.activity.split(`href="${ctx.href("chat")}"`).join(`href="${ctx.href("m-chat")}"`)}</main>
<footer class="h-mtodo__foot"><form class="h-cmtbox" onsubmit="return false">${btn("Attach", { v: "ghost", only: true, icon: ic("paperclip", 18) })}<input class="h-cmtbox__in" type="text" placeholder="Comment…" aria-label="Comment">${btn("Comment", { v: "primary", only: true, icon: ic("up", 18) })}</form></footer>
</div>`;
}

// ================================================================ ⌘K palette (over the board)
export function paletteScreen(ctx) {
  const b = boardParts(ctx);
  const k = b.k;
  const { data } = ctx;
  const { ic, btn, chip } = k;
  const Q = data.palette;
  const T = data.todoDetail;
  const hl = s => esc(s).replace(new RegExp(`(${Q.query})`, "ig"), '<mark class="h-hl">$1</mark>');
  const GI = { Todos: "listTodo", Sessions: "chat", Cron: "cron", Pages: "file" };
  const rows = Q.groups.map(g => `<section class="h-pal__g" role="group" aria-label="${g.kind}"><h2 class="h-pal__gh">${g.kind}</h2>
${g.rows.map(r => {
    const sel = r.id === Q.selected;
    return `<div class="list-box-item h-pal__row ${sel ? "is-sel" : ""}" role="option" aria-selected="${sel}" ${sel ? 'data-selected="true"' : ""} tabindex="${sel ? 0 : -1}"><span class="h-pal__ic">${ic(GI[g.kind], 16)}</span><span class="h-pal__txt"><span class="h-pal__t">${g.kind === "Todos" ? `<span class="h-id">${r.id}</span> ` : ""}${hl(r.title)}</span><span class="h-pal__m">${esc(r.meta)}</span></span>${sel ? ic("enter", 14) : ""}</div>`;
  }).join("")}</section>`).join("");
  const preview = `<aside class="h-pal__pre" aria-label="Preview">
<p class="h-pal__crumb"><span class="h-id">${T.id}</span> · ${data.todoExtra.board}</p>
<h2 class="h-h2">${esc(T.title)}</h2>
<div class="h-chips">${k.stateChip("executing", data.todoExtra.statusElapsed)}<span class="chip chip--sm chip--default chip--soft">${k.bars(T.priority)}<span class="chip__label">${k.PRIO[T.priority]}</span></span><span class="chip chip--sm chip--default chip--soft">${k.circle("kavya")}<span class="chip__label">Kavya</span></span></div>
<p class="h-body h-pal__sum">${esc(T.summary)}</p>
<div class="h-wb" role="group" aria-label="Workbench"><h2 class="h-rsec__h">Workbench</h2>
<div class="h-wb__row"><span class="h-wb__k">Move</span><div class="h-wb__seg">${data.boardColumns.map(c => `<button class="button button--sm ${c.from === "executing" ? "button--secondary h-wb__on" : "button--ghost"}" type="button" ${c.from === "executing" ? 'aria-pressed="true"' : 'aria-pressed="false"'}>${c.label}</button>`).join("")}</div></div>
<div class="h-wb__row"><span class="h-wb__k">Assign</span><button class="button button--tertiary button--sm h-filter" type="button">${k.circle("kavya")}<span>Kavya Nair</span>${ic("chevdown", 14)}</button></div>
<div class="h-wb__row h-wb__row--c"><input class="input input--secondary h-wb__in" type="text" aria-label="Comment on ${T.id}" placeholder="Comment on ${T.id}…">${btn("Comment", { v: "secondary" })}</div>
</div></aside>`;
  const modal = `<div class="modal__backdrop modal__backdrop--opaque h-pal__back"><div class="h-pal" role="dialog" aria-modal="true" aria-label="Command palette">
<div class="h-pal__q">${ic("search", 20)}<input class="h-pal__in" type="text" value="${Q.query}" aria-label="Search Hundredfold" placeholder="Search …">${k.kbd("esc", "Close")}</div>
<div class="h-pal__body"><div class="list-box h-pal__list" role="listbox" aria-label="Results">${rows}</div>${preview}</div>
<footer class="h-pal__foot"><span class="h-pal__cmds"><span class="h-pal__ft">Commands</span>${Q.commands.map(c => `<code class="h-cmdhint">${esc(c)}</code>`).join("")}</span><span class="h-pal__keys">${k.kbd("↑↓")}<span>Navigate</span>${k.kbd("↵")}<span>Open</span></span></footer>
</div></div>`;
  return `<div class="h-behind" aria-hidden="true" inert>${shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1: `<div class="h-page h-page--board h-intab">${b.header}${b.filters}${b.sprint}${b.board}</div>` })}</div>${modal}`;
}

// ================================================================ org
export function orgScreen(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, btn, chip, P, D, emo } = k;
  const sel = "kavya";
  const STAT = { active: "Working", idle: "Idle", blocked: "Blocked", offline: "Offline" };
  const node = id => {
    const p = P[id];
    return `<button class="h-node ${id === sel ? "is-sel" : ""}" type="button" ${id === sel ? 'aria-pressed="true"' : 'aria-pressed="false"'}>${emo(id, "sm")}<span class="h-node__t"><span class="h-node__n">${esc(p.name)}</span><span class="h-node__r">${esc(p.role)} · ${STAT[p.status] || "Working"}</span></span><span class="h-pres h-pres--${p.status}" role="img" aria-hidden="true"></span></button>`;
  };
  const deptBox = d => {
    const ppl = data.people.filter(p => p.dept === d.id);
    const lead = ppl.find(p => p.rank === "manager");
    return `<section class="h-dept" aria-label="${d.name}"><header class="h-dept__h"><span class="h-id">${d.prefix}</span><h2 class="h-dept__t">${d.name}</h2><span class="h-count">${ppl.length}</span></header>
${node(lead.id)}<ul class="h-dept__r">${ppl.filter(p => p !== lead).map(p => `<li>${node(p.id)}</li>`).join("")}</ul></section>`;
  };
  const map = `<div class="h-orgmap">
<div class="h-lead"><section class="h-dept h-dept--lead" aria-label="Leadership"><header class="h-dept__h"><h2 class="h-dept__t">Leadership</h2><span class="h-count">2</span></header><div class="h-lead__row">${node("sam")}<span class="h-lead__link" aria-hidden="true"></span>${node("iris")}</div></section></div>
<div class="h-stem" aria-hidden="true"></div>
<div class="h-depts">${data.departments.map(deptBox).join("")}</div></div>`;
  const p = P[sel];
  const recent = data.chatSessions.filter(s => s.who === sel);
  const detail = `<aside class="h-orgdetail" aria-label="${esc(p.name)}">
<header class="h-od__head"><span class="h-bigav" role="img" aria-label="${esc(p.name)}">${data.avatar[sel]}</span><div class="h-od__name"><h2 class="h-h2">${esc(p.name)}</h2><p class="h-od__id h-mono">${sel}</p></div>
<div class="h-od__acts">${chip(p.rank, { tone: "accent" })}${btn("Edit", { v: "outline", attrs: 'aria-label="Edit employee"' })}${btn("Close", { v: "ghost", only: true, icon: ic("x", 16) })}</div></header>
<div class="h-od__grid"><div class="h-od__f"><p class="h-od__k">Department</p><p class="h-od__v">${D[p.dept].name}</p></div><div class="h-od__f"><p class="h-od__k">Engine</p><p class="h-od__v">claude / ${p.model}</p></div></div>
<section class="h-od__sec"><h3 class="h-od__k">Persona</h3><p class="h-body h-quiet2">${esc(p.role)} in ${D[p.dept].name}.</p></section>
<section class="h-od__sec"><h3 class="h-od__k">Recent Sessions</h3><ul class="h-recent">${recent.map(s => `<li><a class="h-recent__r" href="${ctx.href("chat")}">${s.running ? k.dot("running") : `<span class="h-st h-st--muted">${ic("chat", 14)}</span>`}<span class="h-recent__tt"><span class="h-recent__t">${esc(s.title)}</span><span class="h-when">${s.running ? "Running" : "Idle"} · ${esc(s.when)}</span></span></a></li>`).join("")}</ul></section>
</aside>`;
  return shell(ctx, { rail: "org", a1: "org", focus: 1, label1: "Org", body1: `<div class="h-orgpage h-intab-row"><div class="h-page h-page--org h-intab">${k.largeTitle("Organization", { sub: `${data.people.length} people in ${data.departments.length} departments` })}<div class="h-orgscroll">${map}</div></div>${detail}</div>` });
}

// ================================================================ cron (utility)
export function utilityScreen(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, btn, P } = k;
  const en = data.cron.filter(c => c.enabled).length;
  const LAST = { ok: ["done", "success", "Last run succeeded"], failed: ["failed", "danger", "Last run failed"], retry: ["retry", "warning", "Last run retried"], skipped: ["skipped", "muted", "Last run skipped"] };
  const owners = [...new Set(data.cron.map(c => c.owner))];
  const group = o => {
    const jobs = data.cron.filter(c => c.owner === o);
    return `<section class="h-cgroup" aria-label="${esc(P[o].name)}"><header class="h-cgroup__h">${k.emo(o, "sm")}<h2 class="h-cgroup__t">${esc(P[o].name)}</h2><span class="h-count">${jobs.length}</span></header>
<ul class="h-inset">${jobs.map(c => {
      const [g, tone, lab] = LAST[c.lastResult];
      return `<li class="h-crow ${c.enabled ? "" : "is-off"}"><span class="h-st h-st--${tone}" role="img" aria-label="${lab}" title="${lab}">${ic(g, 18)}</span>
<a class="h-crow__main" href="#"><span class="h-crow__n">${esc(c.name)}</span><span class="h-crow__w">${esc(c.human)}</span></a>
<code class="h-cron">${esc(c.schedule)}</code><span class="h-crow__next h-num">${c.enabled ? esc(c.next) : "Paused"}</span>${k.sw(c.enabled, (c.enabled ? "Disable " : "Enable ") + c.name)}</li>`;
    }).join("")}</ul></section>`;
  };
  const half = Math.ceil(owners.length / 2);
  const controls = `<div class="h-cronbar">${k.tabs([{ label: "Jobs", selected: true }, { label: "Week" }], { label: "Cron view" })}
${k.tabs([{ label: "All", count: data.cron.length, selected: true }, { label: "Enabled", count: en }, { label: "Disabled", count: data.cron.length - en }], { secondary: false, label: "Filter jobs", cls: "h-tabs--plain" })}</div>`;
  return shell(ctx, { rail: "cron", a1: "cron", focus: 1, label1: "Cron", body1: `<div class="h-page h-page--cron h-intab">${k.largeTitle("Cron", { sub: `${data.cron.length} jobs · ${en} enabled`, actions: `<span class="h-updated">Updated just now</span>${btn("Refresh cron jobs", { v: "ghost", only: true, icon: ic("refresh", 16), cls: "h-refresh" })}` })}${controls}
<div class="h-cgrid"><div class="h-ccol">${owners.slice(0, half).map(group).join("")}</div><div class="h-ccol">${owners.slice(half).map(group).join("")}</div></div></div>` });
}

// ================================================================ limits
export function limitsScreen(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { chip } = k;
  const tone = u => u >= 90 ? "danger" : u >= 70 ? "warning" : "accent";
  const card = l => `<article class="card h-limit" aria-labelledby="lim-${l.id}">
<header class="h-limit__h"><div><h2 class="h-limit__n" id="lim-${l.id}">${esc(l.name)}</h2><p class="h-limit__k">${l.kind === "engine" ? "Engine" : "Service"}</p></div><span class="h-fresh"><span class="h-fresh__dot" aria-hidden="true"></span>Live</span></header>
<div class="h-win"><div class="h-win__l"><span>${esc(/window$/i.test(l.window) ? l.window : l.window + " window")}</span><strong class="h-num">${l.used}%</strong></div>${k.meter(/window$/i.test(l.window) ? l.window : l.window + " window", l.used, { tone: tone(l.used), hideLabel: true })}<p class="h-win__r">${esc(l.resets)}</p></div>
<div class="h-win"><div class="h-win__l"><span>Weekly</span>${l.weekly == null ? '<span class="h-quiet">No weekly window</span>' : `<strong class="h-num">${l.weekly}%</strong>`}</div>${l.weekly == null ? "" : k.meter("Weekly", l.weekly, { tone: tone(l.weekly), hideLabel: true })}</div>
${l.note ? `<p class="h-limit__note">${esc(l.note)}</p>` : ""}
</article>`;
  return shell(ctx, { rail: "limits", a1: "limits", focus: 1, label1: "Limits", hoverAt: data.panes[0].tabs[1].title, extra1: chatParts(ctx).hoverCard("top:42px;left:354px;width:344px"), body1: `<div class="h-page h-page--limits h-intab">${k.largeTitle("Limits", { sub: "Engine usage windows and quotas", actions: k.btn("Refresh engine limits", { v: "ghost", only: true, icon: k.ic("refresh", 18), cls: "h-refresh" }) })}<div class="h-limits">${data.limitsV3.map(card).join("")}</div></div>` });
}

// ================================================================ settings
// Calendar settings values the frozen data does not carry (data gap): working hours, time zone,
// defaults, the scheduler's engine/model, buffer and freeze window (spec FR-011, FR-025, FR-026).
const CALSET = { days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], work: [1, 1, 1, 1, 1, 0, 0], hours: "08:00 – 19:00", tz: "Europe/London (GMT+0)",
  estimate: "30m", minChunk: "30m", buffer: "0m", freeze: "60m", engine: "Claude · Sonnet", employee: "None" };
export function settingsScreen(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, btn, sw, search } = k;
  const S = data.settingsV3, CAL = data.calendar;
  const SWATCH = { Blue: "oklch(55% .195 253.83)", Violet: "oklch(55% .2 295)", Green: "oklch(55% .15 150)", Orange: "oklch(62% .18 50)", Pink: "oklch(58% .2 355)", Graphite: "oklch(45% .01 286)" };
  const field = (label, ctrl, hint = "") => `<div class="h-frow"><div class="h-frow__t"><span class="h-frow__l">${label}</span>${hint ? `<span class="h-frow__h">${hint}</span>` : ""}</div><div class="h-frow__c">${ctrl}</div></div>`;
  const select = (value, label, cls = "") => `<div class="select"><button class="select__trigger h-sel ${cls}" type="button" aria-label="${esc(label)}: ${esc(value)}"><span class="select__value">${esc(value)}</span><span class="select__indicator">${ic("chevdown", 16)}</span></button></div>`;
  const collapsed = name => `<li><button class="h-srow" type="button" aria-expanded="false"><span>${name}</span>${ic("chevron", 16)}</button></li>`;
  const sec = (name, body, { hint = "" } = {}) => `<section class="h-sset" aria-label="${name}"><h2 class="h-sset__h">${name}</h2>${hint ? `<p class="h-sset__d">${hint}</p>` : ""}<div class="h-inset h-inset--pad">${body}</div></section>`;
  const appearance = sec("Appearance", field("Theme", k.tabs(["Light", "Dark", "System"].map(t => ({ label: t, selected: t === S.appearance.theme })), { label: "Theme" }))
    + field("Accent", `<div class="h-swatches" role="radiogroup" aria-label="Accent">${S.appearance.accents.map(a => `<button class="h-swatch ${a === S.appearance.accent ? "is-on" : ""}" type="button" role="radio" aria-checked="${a === S.appearance.accent}" aria-label="${a}" title="${a}" style="--sw:${SWATCH[a]}">${a === S.appearance.accent ? ic("check", 14) : ""}</button>`).join("")}</div>`));
  const google = `<div class="h-gcal"><span class="h-gcal__ic">${ic("google", 20)}</span><span class="h-gcal__t"><span class="h-gcal__n">${CAL.sync.provider}</span><span class="h-gcal__a h-mono">${CAL.sync.account}</span></span><span class="h-gcal__st">${k.chip("Connected", { tone: "success", icon: ic("check", 12) })}<span class="h-gcal__s">${ic("refresh", 12)}${CAL.sync.state}</span></span><span class="h-gcal__acts">${btn("Sync now", { v: "secondary", icon: ic("refresh", 14) })}${btn("Disconnect", { v: "tertiary" })}</span></div>`;
  const week = `<div class="h-week" role="group" aria-label="Working days">${CALSET.days.map((d, i) => `<button class="h-week__d ${CALSET.work[i] ? "is-on" : ""}" type="button" aria-pressed="${!!CALSET.work[i]}">${d}</button>`).join("")}</div>`;
  const calendar = `<section class="h-sset h-sset--open h-sset--tab" aria-labelledby="set-cal-h">
<div class="h-inset h-inset--pad">
<div class="h-frow">${google}</div>
${field("Write work blocks to Google", sw(true, "Write work blocks to Google"))}
${field("Working hours", `<div class="h-hours">${week}<span class="h-hours__t h-num">${CALSET.hours}</span></div>`)}
${field("Time zone", select(CALSET.tz, "Time zone", "h-sel--wide"))}
${field("Default estimate", select(CALSET.estimate, "Default estimate", "h-sel--short"), "Shown as suggested on Todos without one")}
${field("Default minimum chunk", select(CALSET.minChunk, "Default minimum chunk", "h-sel--short"))}
${field("Buffer between blocks", select(CALSET.buffer, "Buffer between blocks", "h-sel--short"))}
${field("Freeze window", select(CALSET.freeze, "Freeze window", "h-sel--short"), "Blocks starting sooner are never moved")}
</div>
<h3 class="h-sset__sub">Scheduler</h3>
<div class="h-inset h-inset--pad">
${field("Runs", `<span class="h-frow__v">${CAL.scheduler.runs}</span>`, `Last run ${CAL.scheduler.lastRun} · next ${CAL.scheduler.nextRun}`)}
${field("Engine and model", select(CALSET.engine, "Scheduler engine and model", "h-sel--wide"))}
${field("Employee", select(CALSET.employee, "Scheduler employee", "h-sel--wide"), "None: runs as a plain session, never dispatched")}
</div></section>`;
  const body1 = settingsTab(ctx, { title: "Calendar", body: calendar });
  void appearance; void collapsed;
  return shell(ctx, { rail: "settings", a1: "settings", focus: 1, label1: "Settings", body1 });
}

// v4.1: Settings is a tab with its own section navigation inside it; Calendar is the section shown.
// Exported so the calendar states (Google connection, errors) sit in the same frame.
export function settingsTab(ctx, { title = "Calendar", body, tag = true, saved = true } = {}) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, search } = k;
  const S = data.settingsV3;
  const order = [S.sections[0], "Calendar", ...S.sections.slice(1)];
  const NAVIC = { Appearance: "monitor", Calendar: "calendar", Branding: "sparkle", Pairing: "key", People: "user", "Keyboard Shortcuts": "keyboard", "Gateway Configuration": "globe", "Engine Configuration": "bot", "Engine Fallbacks": "repeat", Sessions: "chat", Connectors: "hook", Voice: "mic", Plugins: "zap", Reset: "refresh" };
  const nav = `<nav class="h-setnav" aria-label="Settings sections"><h1 class="h-setnav__t">Settings</h1>${search("Search settings", { label: "Search settings", cls: "h-setnav__q" })}<ul class="h-setnav__l">${order.map(n => `<li><a class="h-setnav__i ${n === title ? "is-on" : ""}" href="#" ${n === title ? 'aria-current="page"' : ""}>${ic(NAVIC[n] || "settings", 16)}<span>${n}</span></a></li>`).join("")}</ul></nav>`;
  const savedHtml = saved === true ? `<span class="h-saved" role="status">${ic("check", 14)}${S.saveStatus}</span>` : (saved || "");
  const main = `<div class="h-setmain"><header class="h-setmain__h"><h2 class="h-h2" id="set-cal-h">${title}</h2>${tag ? `<span class="h-sset__tag">${ic("calendar", 12)}Personal board · ME</span>` : ""}<span class="h-grow"></span>${savedHtml}</header><div class="h-setmain__scroll">${body}</div></div>`;
  return `<div class="h-settab">${nav}${main}</div>`;
}

// ================================================================ mobile board
export function mBoardScreen(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, btn } = k;
  const B = data.board;
  const cols = data.boardColumns.map((c, i) => {
    const items = data.todos.filter(t => t.status === c.from);
    return `<section class="h-mcol" aria-label="${c.label}"><header class="h-col__head">${k.glyph(c.from, 16)}<h2 class="h-col__t">${c.label}</h2><span class="h-count">${items.length}</span></header><div class="h-mcol__list">${items.map(t => k.todoCard(t, { mobile: true })).join("")}</div></section>`;
  }).join("");
  return `<div class="h-m h-m--board">
<header class="h-mhead"><h1 class="h-mtitle"><button class="h-switcher h-switcher--m" type="button" aria-label="Board: ${B.name}. Switch board">${B.name}${ic("chevdown", 22)}</button></h1>
<div class="h-mhead__row">${btn("Filters", { v: "tertiary", icon: ic("filter", 16) })}<span class="h-grow"></span>${k.tabs([{ label: "Board", selected: true }, { label: "List" }], { label: "Layout" })}</div>
<div class="h-coldots" role="tablist" aria-label="Columns">${data.boardColumns.map((c, i) => `<button class="h-coldot ${i === 0 ? "is-on" : ""}" role="tab" type="button" aria-selected="${i === 0}" aria-label="${c.label}"></button>`).join("")}</div></header>
<main class="h-mcols">${cols}</main>
<button class="button button--primary button--icon-only h-fab" type="button" aria-label="New Todo">${ic("plus", 24)}</button>
${k.tabBar("todos")}
</div>`;
}
