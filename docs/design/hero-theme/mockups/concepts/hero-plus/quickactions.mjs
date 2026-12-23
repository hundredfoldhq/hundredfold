import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";
import { boardParts, settingsTab } from "./pages.mjs";

// Hero · Advanced: quick actions on a Todo (spec 019-quick-actions).
// Screens: qa-menu (concept A, the flyout), qa-inline (concept B), qa-runner (concept C), qa-unavailable,
// qa-confirm, qa-sent, qa-result, qa-failed, qa-settings, qa-edit, qa-project, qa-agent, qa-where, m-qa-sheet, m-qa-confirm, m-qa-result, m-qa-edit.
// Sample data only: the kit's departments, people and Todo ids, plus invented actions and a placeholder repository.

// ---------------------------------------------------------------- sample data
const PR = "example-org/platform#412";
const ACTIONS = [
  { id: "merge-pr", icon: "pr", name: "Merge PR", when: "In review", needs: "a pull request", to: "The Todo's agent", asks: true },
  { id: "deploy-staging", icon: "up", name: "Deploy to staging", when: "In review, Done", needs: "a pull request", to: "Tomas Reyes", asks: true },
  { id: "where", icon: "comment", name: "Where does this stand?", when: "Any status", needs: "", to: "The Todo's agent", asks: false },
  { id: "plan", icon: "listChecks", name: "Write a plan first", when: "To do", needs: "", to: "The Todo's agent", asks: false },
];
// The project's own action and the agent's own, for the Todos that have them (PLT-228 is in Integrations, held by Kavya).
const SYNC = { id: "sync", icon: "refresh", name: "Re-run the carrier sync", when: "In review, Done", needs: "", to: "The Todo's agent", asks: true };
const EXPLAIN = { id: "explain", icon: "notes", name: "Explain the change", when: "In review, Done", needs: "a pull request", to: "The Todo's agent", asks: false };
const RELEASE = { id: "release", icon: "listChecks", name: "Draft the release note", when: "Done", needs: "", to: "The Todo's agent", asks: true };
const by = id => ACTIONS.find(a => a.id === id);
const MERGE_PROMPT = "Merge the pull request for this Todo, then watch the build on the main branch until it passes. If a check is failing or there are conflicts, stop and tell me. Do not fix them first.";
const REPLY = "Merged #412 into main. The main build passed in 6 minutes. Nothing else was deployed.";

const X = {
  quick: '<path d="m4 12 16-8-6 17-3-7Z"/><path d="m11 14 9-10"/>',
};
function helpers(ctx) {
  const k = kit(ctx);
  const ic = (name, size = 16, extra = "") => X[name]
    ? `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${X[name]}</svg>`
    : k.ic(name, size, extra);
  return { k, ic };
}

// ---------------------------------------------------------------- menu parts
const item = (label, { icon = "", sub = "", trail = "", cls = "", attrs = "", off = false } = {}) =>
  `<button class="h-qa-item ${sub ? "has-sub" : ""} ${off ? "is-off" : ""} ${cls}" role="menuitem" type="button" ${off ? 'aria-disabled="true"' : ""} ${attrs}>${icon ? `<span class="h-qa-item__i">${icon}</span>` : ""}<span class="h-qa-item__b"><span class="h-qa-item__t">${esc(label)}</span>${sub ? `<span class="h-qa-item__s">${esc(sub)}</span>` : ""}</span>${trail}</button>`;
const sep = `<div class="h-qa-sep" role="separator"></div>`;
const menu = (label, style, body, cls = "") => `<div class="h-qa-menu popover ${cls}" role="menu" aria-label="${esc(label)}" style="${style}"><div class="popover__dialog">${body}</div></div>`;

// The rest of the card's menu as the product has it today: Open, Keep, Assign to, the moves and the sprint.
function cardMenuRest(ctx, { id, status, open = true }) {
  const { k, ic } = helpers(ctx);
  const held = (t) => `<span class="h-qa-item__v">${esc(t)}</span>${ic("chevron", 14)}`;
  const moves = [["backlog", "To do"], ["blocked", "Blocked"], ["executing", "In progress"], ["in_review", "In review"], ["done", "Done"]].filter(([s]) => s !== status);
  const agent = ctx.data.todos.find(t => t.id === id).assignee;
  return `${open ? item("Open") : ""}${status === "backlog" && agent ? item("Dispatch") : ""}${item("Keep on Home")}${sep}
<p class="h-qa-lbl">Assign to</p>${item("Employee", { trail: held(agent ? k.P[agent].name : "None"), attrs: 'aria-haspopup="menu"' })}${item("Person", { trail: held("None"), attrs: 'aria-haspopup="menu"' })}${sep}
${moves.map(([s, l]) => item(`Move to ${l}`, { icon: k.glyph(s, 16) })).join("")}`;
}
const quickRow = (ic, open) => item("Quick actions", { icon: ic("quick", 16), cls: open ? "is-open" : "", trail: ic("chevron", 14), attrs: `aria-haspopup="menu" aria-expanded="${open}"` });
const actionItem = (ic, a, { sub = "", off = false, cls = "" } = {}) => item(a.asks && !off ? `${a.name}…` : a.name, { icon: ic(a.icon, 16), sub, off, cls });

const EDIT = "Edit quick actions";
const place = t => `<p class="h-qa-lbl">${esc(t)}</p>`;
// Everything PLT-228 offers, by place: its project, its department, its agent.
const placed = ic => `${place("Integrations")}${actionItem(ic, SYNC, { sub: "To Kavya" })}${sep}
${place("Platform")}${actionItem(ic, by("merge-pr"), { sub: `To Kavya · ${PR}`, cls: "is-hot" })}${actionItem(ic, by("deploy-staging"), { sub: "To Tomas" })}${actionItem(ic, by("where"), { sub: "To Kavya" })}${sep}
${place("Kavya")}${actionItem(ic, EXPLAIN, { sub: "To Kavya" })}`;

// ---------------------------------------------------------------- the board behind
const tile = id => new RegExp(`<article class="h-card([^"]*)" aria-label="${id} [^"]*">([\\s\\S]*?)</article>`);
function board(ctx, { target = "", chip = null, after = "", body2 } = {}) {
  const b = boardParts(ctx);
  let cols = b.board;
  if (target) cols = cols.replace(tile(target), (m, c) => m.replace(`h-card${c}"`, `h-card${c} is-qa-target"`));
  for (const c of [chip].flat().filter(Boolean)) cols = cols.replace(tile(c.id), m => m.replace("</article>", `${c.html}</article>`));
  let html = shell(ctx, { rail: "todos", a1: "todos", focus: 1, label1: "Todos board", body1: `<div class="h-page h-page--board h-intab">${b.header}${b.filters}${b.sprint}${cols}</div>`, ...(body2 ? { body2, label2: "Rate-limit headers" } : {}) });
  if (body2) {
    const at = html.indexOf("h-pane surface h-p2");
    const old = ctx.data.panes[1].tabs[1];
    html = html.slice(0, at) + html.slice(at).replaceAll(esc(old.title), "Rate-limit headers").replace(`<span class="h-tl__e">${ctx.data.avatar[old.who]}</span>`, `<span class="h-tl__e">${ctx.data.avatar.kavya}</span>`).replace(/<span class="h-tbadge".*?<\/span>/, "");
  }
  return html + after;
}
const PT = { x: 800, y: 318 };

// ================================================================ concept A: the flyout
function flyout(ctx, { left, top }) {
  const { ic } = helpers(ctx);
  return menu("Quick actions for PLT-228", `left:${left}px;top:${top}px;width:296px`, `
${placed(ic)}
${sep}${item(EDIT, { icon: ic("settings", 16) })}`);
}
export function qaMenuScreen(ctx) {
  const { ic } = helpers(ctx);
  const root = menu("PLT-228 actions", `left:${PT.x}px;top:${PT.y}px;width:232px`, `<p class="h-qa-lbl">PLT-228</p>${item("Open")}${quickRow(ic, true)}${cardMenuRest(ctx, { id: "PLT-228", status: "in_review", open: false })}`);
  return board(ctx, { target: "PLT-228", after: root + flyout(ctx, { left: PT.x + 236, top: PT.y + 58 }) });
}

// ================================================================ concept B: the actions are in the menu itself
export function qaInlineScreen(ctx) {
  const { ic } = helpers(ctx);
  const root = menu("PLT-228 actions", `left:${PT.x}px;top:${PT.y - 60}px;width:272px`, `<p class="h-qa-lbl">PLT-228</p>
${actionItem(ic, SYNC, { sub: "To Kavya" })}${actionItem(ic, by("merge-pr"), { sub: `To Kavya · ${PR}`, cls: "is-hot" })}
${item("More quick actions", { icon: ic("quick", 16), trail: ic("chevron", 14), attrs: 'aria-haspopup="menu"' })}${sep}${cardMenuRest(ctx, { id: "PLT-228", status: "in_review" })}`);
  return board(ctx, { target: "PLT-228", after: root });
}

// ================================================================ concept C: a searchable runner with the message in view
export function qaRunnerScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const row = (a, { on = false, sub }) => `<li><button class="h-qa-run__i ${on ? "is-on" : ""}" role="option" aria-selected="${on}" type="button">${ic(a.icon, 16)}<span class="h-qa-item__b"><span class="h-qa-item__t">${esc(a.name)}</span><span class="h-qa-item__s">${esc(sub)}</span></span></button></li>`;
  const dlg = `<div class="modal__backdrop modal__backdrop--opaque h-qa-back"><div class="h-qa-run" role="dialog" aria-modal="true" aria-label="Quick actions for PLT-228">
<header class="h-qa-run__q">${k.search("Find a quick action", { label: "Find a quick action" })}<span class="h-id">PLT-228</span></header>
<div class="h-qa-run__b"><ul class="h-qa-run__l" role="listbox" aria-label="Quick actions">${row(SYNC, { sub: "Integrations · to Kavya" })}${row(by("merge-pr"), { on: true, sub: "Platform · to Kavya" })}${row(by("deploy-staging"), { sub: "Platform · to Tomas" })}${row(by("where"), { sub: "Platform · to Kavya" })}${row(EXPLAIN, { sub: "Kavya's own · to Kavya" })}</ul>
<div class="h-qa-run__p">${facts(ctx)}${message(ctx)}${note("qa-note-r")}</div></div>
<footer class="h-qa-run__f"><span class="h-sub">Nothing is sent until you press the button.</span><span class="h-grow"></span>${k.btn("Cancel", { v: "tertiary", sm: false })}${k.btn("Merge PR", { v: "primary", sm: false, icon: ic("pr", 16) })}</footer></div></div>`;
  return `<div class="h-behind" aria-hidden="true" inert>${board(ctx, { target: "PLT-228" })}</div>${dlg}`;
}

// ================================================================ why an action cannot run
export function qaUnavailableScreen(ctx) {
  const { ic } = helpers(ctx);
  const x = 190, y = 450;
  const root = menu("PLT-223 actions", `left:${x}px;top:${y - 40}px;width:232px`, `<p class="h-qa-lbl">PLT-223</p>${item("Open")}${quickRow(ic, true)}${cardMenuRest(ctx, { id: "PLT-223", status: "backlog", open: false })}`);
  const fly = menu("Quick actions for PLT-223", `left:${x + 236}px;top:${y + 18}px;width:296px`, `
<p class="h-qa-note">${ic("user", 16)}<span>PLT-223 has no agent, so there is nobody to send these to.</span></p>
${item("Assign an agent", { icon: ic("plus", 16), cls: "is-link", trail: ic("chevron", 14), attrs: 'aria-haspopup="menu"' })}${sep}
${actionItem(ic, by("plan"), { off: true, sub: "Needs an agent" })}${actionItem(ic, by("where"), { off: true, sub: "Needs an agent" })}
${sep}${item(EDIT, { icon: ic("settings", 16) })}`);
  return board(ctx, { target: "PLT-223", after: root + fly });
}

// ================================================================ confirm
function facts(ctx) {
  const { k } = helpers(ctx);
  return `<dl class="h-qa-facts"><div><dt>To</dt><dd><span class="h-who">${k.circle("kavya", "Kavya Nair")}<span>Kavya Nair</span></span><span class="h-qa-quiet">Idle, starts now</span></dd></div>
<div><dt>Todo</dt><dd><span class="h-id">PLT-228</span><span>Rate-limit headers on public endpoints</span></dd></div>
<div><dt>Project</dt><dd>Platform / Integrations</dd></div>
<div><dt>Pull request</dt><dd><a class="h-link h-qa-pr" href="#">${PR}</a></dd></div>
<div><dt>Action from</dt><dd>Platform</dd></div></dl>`;
}
function message() {
  return `<div class="h-qa-fld"><h3 class="h-qa-fld__l">What Kavya will be told</h3><p class="h-qa-msg">${esc(MERGE_PROMPT)}</p></div>`;
}
const note = (id, rows = 2) => `<div class="h-qa-fld"><label class="h-qa-fld__l" for="${id}">Add a note <span class="h-qa-quiet">Optional</span></label><textarea id="${id}" class="textarea textarea--secondary" rows="${rows}" placeholder="Anything Kavya should know this time"></textarea></div>`;
export function qaConfirmScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const dlg = `<div class="modal__backdrop modal__backdrop--opaque h-qa-back"><div class="h-qa-dlg" role="dialog" aria-modal="true" aria-labelledby="qa-c-t" aria-describedby="qa-c-d">
<header class="h-qa-dlg__h"><div><h2 class="h-h2" id="qa-c-t">Merge PR for PLT-228?</h2><p class="h-sub" id="qa-c-d">This goes to Kavya as a message from you.</p></div>${k.btn("Close", { v: "ghost", only: true, icon: ic("x", 16) })}</header>
${facts(ctx)}${message(ctx)}${note("qa-note")}
<footer class="h-qa-dlg__f">${k.btn("Cancel", { v: "tertiary", sm: false })}${k.btn("Merge PR", { v: "primary", sm: false, icon: ic("pr", 16) })}</footer></div></div>`;
  return `<div class="h-behind" aria-hidden="true" inert>${board(ctx, { target: "PLT-228" })}</div>${dlg}`;
}

// ================================================================ sent, and the reply
const runChip = (ctx, state) => {
  const { k, ic } = helpers(ctx);
  const OTHER = { waiting: ["clock", "wait", "Deploy to staging", "waiting", "Tomas has not started it"], failed: ["failed", "bad", "Merge PR", "not finished", "the turn failed"] }[state];
  if (OTHER) return `<button class="h-qa-chip h-qa-chip--${OTHER[1]}" type="button" ${state === "failed" ? 'aria-expanded="true"' : ""} aria-label="${OTHER[2]}: ${OTHER[3]}, ${OTHER[4]}">${ic(OTHER[0], 14)}<span class="h-qa-chip__n">${OTHER[2]}</span><span class="h-qa-chip__s">· ${OTHER[3]}</span></button>`;
  return state === "working"
    ? `<button class="h-qa-chip h-qa-chip--run" type="button" aria-label="Merge PR: Kavya is working on it">${k.spinner("accent", "Working")}<span class="h-qa-chip__n">Merge PR</span><span class="h-qa-chip__s">· working</span></button>`
    : `<button class="h-qa-chip h-qa-chip--new" type="button" aria-expanded="true" aria-label="Merge PR: Kavya replied">${ic("comment", 14)}<span class="h-qa-chip__n">Merge PR</span><span class="h-qa-chip__s">· replied</span></button>`;
};
export function qaSentScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const toast = `<div class="h-qa-toast" role="status">${ic("check", 16)}<span class="h-qa-toast__t"><strong>Merge PR sent to Kavya</strong><span>You will see the reply on the card.</span></span>${k.btn("Open chat", { v: "tertiary" })}${k.btn("Dismiss", { v: "ghost", only: true, icon: ic("x", 16) })}</div>`;
  return board(ctx, { chip: { id: "PLT-228", html: runChip(ctx, "working") }, after: toast });
}
function chatWithKavya(ctx) {
  const { k, ic } = helpers(ctx);
  const { emo } = k;
  return `<div class="h-tri"><div class="h-chead h-tri__head"><h1 class="h-tri__t">Rate-limit headers</h1><a class="h-tlink h-tlink--main" href="#" title="Main Todo: Rate-limit headers on public endpoints">${k.glyph("in_review", 14)}<span class="h-tlink__id h-mono">PLT-228</span><span class="h-tlink__t">Rate-limit headers on public endpoints</span></a></div>
<div class="h-thread__scroll"><div class="h-thread__col">
<div class="h-tri__m">${emo("kavya", "sm")}<div class="h-prose"><p>The pull request is ready for review: ${PR}. Every public endpoint now returns the three rate-limit headers.</p></div></div>
<div class="h-umsg h-qa-umsg"><div class="h-bubble"><p class="h-qa-from">${ic("quick", 14)}<strong>Merge PR</strong><span>quick action</span></p><p>${esc(MERGE_PROMPT)}</p></div><span class="h-umsg__time">14:02</span></div>
<div class="h-tri__m">${emo("kavya", "sm")}<div class="h-prose"><p>${esc(REPLY)}</p></div></div>
</div></div>
<div class="h-thread__foot"><form class="h-tri__in" onsubmit="return false"><input class="h-tri__f" type="text" aria-label="Reply to Kavya" placeholder="Reply to Kavya…" autocomplete="off">${k.btn("Send", { v: "primary", only: true, icon: ic("up", 16) })}</form></div></div>`;
}
export function qaResultScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const pop = `<section class="h-qa-pop popover" role="dialog" aria-label="Merge PR: Kavya's reply" style="left:598px;top:432px"><div class="popover__dialog"><header class="h-qa-pop__h">${k.emo("kavya", "sm")}<p><strong>Kavya replied</strong><span class="h-qa-quiet">Merge PR · sent 14:02, replied 14:10</span></p>${k.btn("Close", { v: "ghost", only: true, icon: ic("x", 16) })}</header>
<p class="h-qa-pop__t">${esc(REPLY)}</p><footer class="h-qa-pop__f">${k.btn("Mark done", { v: "primary", icon: ic("check", 16) })}${k.btn("Open chat", { v: "tertiary" })}</footer></div></section>`;
  return board(ctx, { chip: { id: "PLT-228", html: runChip(ctx, "replied") }, after: pop, body2: chatWithKavya(ctx) });
}

export function qaFailedScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const pop = `<section class="h-qa-pop popover" role="dialog" aria-label="Merge PR: not finished" style="left:598px;top:432px"><div class="popover__dialog"><header class="h-qa-pop__h">${k.emo("kavya", "sm")}<p><strong>Merge PR was not finished</strong><span class="h-qa-quiet">Sent to Kavya 14:02, stopped 14:03</span></p>${k.btn("Close", { v: "ghost", only: true, icon: ic("x", 16) })}</header>
<p class="h-qa-pop__t">Kavya's turn ended with an error: the engine closed the connection. Check the chat before you try again, in case part of it was done.</p><footer class="h-qa-pop__f">${k.btn("Open chat", { v: "primary" })}${k.btn("Try again…", { v: "tertiary" })}</footer></div></section>`;
  return board(ctx, { chip: [{ id: "PLT-228", html: runChip(ctx, "failed") }, { id: "SUP-79", html: runChip(ctx, "waiting").replaceAll("Deploy to staging", "Where does this stand?").replace("Tomas", "Lena") }], after: pop });
}

// ================================================================ settings: the list, the editor, a project
function settings(ctx, body, { saved = false } = {}) {
  const { ic } = helpers(ctx);
  const tab = settingsTab(ctx, { title: "Quick actions", body, tag: false, saved })
    .replace(/(<li><a class="h-setnav__i[^>]*>(?:(?!<\/li>).)*<span>Calendar<\/span><\/a><\/li>)/s, `$1<li><a class="h-setnav__i is-on" href="#" aria-current="page">${ic("quick", 16)}<span>Quick actions</span></a></li>`);
  return shell(ctx, { rail: "settings", a1: "settings", focus: 1, label1: "Settings", body1: tab });
}
const selectBox = (ic, value, label, cls = "") => `<div class="select ${cls}"><button class="select__trigger h-qa-sel" type="button" aria-label="${esc(label)}: ${esc(value)}"><span class="select__value">${esc(value)}</span><span class="select__indicator">${ic("chevdown", 16)}</span></button></div>`;
const summary = a => [a.when, a.needs && `needs ${a.needs}`, `to ${a.to === "The Todo's agent" ? "the Todo's agent" : a.to}`, a.asks ? "asks first" : "sends at once"].filter(Boolean).join(" · ");
const actionRow = (ctx, a, { from = "", on = true, own = true } = {}) => {
  const { k, ic } = helpers(ctx);
  return `<li class="h-qa-row ${on ? "" : "is-off"}">${own ? `<button class="h-qa-grip" type="button" aria-label="Reorder ${esc(a.name)}">${ic("grip", 16)}</button>` : `<span class="h-qa-grip" aria-hidden="true"></span>`}<span class="h-qa-row__i">${ic(a.icon, 18)}</span><a class="h-qa-row__m" href="${ctx.href("qa-edit")}"><span class="h-qa-row__n">${esc(a.name)}${from ? `<span class="h-qa-from-tag">From ${esc(from)}</span>` : ""}</span><span class="h-qa-row__s">${esc(summary(a))}</span></a>${k.sw(on, `${a.name}: ${on ? "on" : "off"}`)}</li>`;
};
export function qaSettingsScreen(ctx) {
  const { k, ic } = helpers(ctx);
  return settings(ctx, `<section class="h-qa-set"><p class="h-sub h-qa-lead">A quick action sends a message you wrote earlier to the agent on a Todo. It shows when you right-click a Todo.</p>
<div class="h-qa-bar"><span class="h-qa-bar__l" aria-hidden="true">Actions for</span>${selectBox(ic, "Platform", "Actions for", "h-qa-wide")}<span class="h-grow"></span>${k.btn("Copy from…", { v: "tertiary" })}${k.btn("New action", { v: "primary", icon: ic("plus", 16) })}</div>
<ul class="h-inset h-qa-list" aria-label="Platform's quick actions">${ACTIONS.map(a => actionRow(ctx, a)).join("")}</ul>
<p class="h-qa-hint">These show on every Todo in Platform. A project can turn one off or add its own. Saved in <code class="h-mono">org/platform/department.yaml</code>.</p></section>`);
}
export function qaProjectScreen(ctx) {
  const { k, ic } = helpers(ctx);
  return settings(ctx, `<section class="h-qa-set"><p class="h-sub h-qa-lead">Integrations has everything Platform has, plus its own. Turn off one it should not offer.</p>
<div class="h-qa-bar"><span class="h-qa-bar__l" aria-hidden="true">Actions for</span>${selectBox(ic, "Platform / Integrations", "Actions for", "h-qa-wide")}<span class="h-grow"></span>${k.btn("Copy from…", { v: "tertiary" })}${k.btn("New action", { v: "primary", icon: ic("plus", 16) })}</div>
<ul class="h-inset h-qa-list" aria-label="Integrations quick actions">${actionRow(ctx, SYNC)}${ACTIONS.map(a => actionRow(ctx, a, { from: "Platform", own: false, on: a.id !== "plan" })).join("")}</ul>
<p class="h-qa-hint">Edit an action marked From Platform in Platform. Changes there show here too.</p></section>`);
}
const agentBody = (ctx, open = "") => {
  const { k, ic } = helpers(ctx);
  return `<section class="h-qa-set"><p class="h-sub h-qa-lead">These show on every Todo Kavya holds, in any department, after the project's and the department's.</p>
<div class="h-qa-bar"><span class="h-qa-bar__l" aria-hidden="true">Actions for</span><span class="h-qa-anchor">${selectBox(ic, "Kavya Nair", "Actions for", "h-qa-wide")}${open}</span><span class="h-grow"></span>${k.btn("Copy from…", { v: "tertiary" })}${k.btn("New action", { v: "primary", icon: ic("plus", 16) })}</div>
<ul class="h-inset h-qa-list" aria-label="Kavya's quick actions">${[EXPLAIN, RELEASE].map(a => actionRow(ctx, a)).join("")}</ul>
<p class="h-qa-hint">Give Kavya a Todo and they show on it. Give it to somebody else and they go. Saved in Kavya's own file.</p></section>`;
};
export const qaAgentScreen = ctx => settings(ctx, agentBody(ctx));
// The "Actions for" list, open: departments with their projects beneath, then agents.
export function qaWhereScreen(ctx) {
  const { k, ic } = helpers(ctx);
  const opt = (label, n, { on = false, sub = false, pic = "" } = {}) => `<li class="h-qa-opt ${sub ? "is-sub" : ""} ${on ? "is-on" : ""}" role="option" aria-selected="${on}">${pic}<span class="h-qa-opt__n">${esc(label)}</span>${on ? ic("check", 14) : ""}<span class="h-qa-quiet">${n || "None"}</span></li>`;
  const group = (label, rows) => `<ul role="group" aria-label="${label}"><li class="h-qa-lbl" role="presentation">${label}</li>${rows}</ul>`;
  const list = `<div class="h-qa-where popover"><div class="popover__dialog">${k.search("Find a department, project or agent", { label: "Find a department, project or agent" })}<div class="h-qa-where__l" role="listbox" aria-label="Actions for">
${group("Departments and projects", `${opt("Platform", 4)}${opt("Integrations", 1, { sub: true })}${opt("Exports", 0, { sub: true })}${opt("Support", 2)}${opt("Macros", 0, { sub: true })}`)}
${group("Agents", ["kavya", "tomas", "lena"].map(id => opt(k.P[id].name, id === "kavya" ? 2 : 0, { on: id === "kavya", pic: k.circle(id, "") })).join(""))}</div></div></div>`;
  return settings(ctx, agentBody(ctx, list));
}
const statusPick = (ctx, on) => {
  const { k, ic } = helpers(ctx);
  return `<div class="h-qa-picks" role="group" aria-label="Show when the Todo is">${["backlog", "executing", "blocked", "in_review", "done"].map(s => `<button class="h-qa-pick ${on.includes(s) ? "is-on" : ""}" type="button" aria-pressed="${on.includes(s)}">${on.includes(s) ? ic("check", 14) : k.glyph(s, 14)}<span>${k.ST[s].label}</span></button>`).join("")}</div>`;
};
function editor(ctx, { phone = false } = {}) {
  const { k, ic } = helpers(ctx);
  const id = phone ? "m" : "d";
  const insert = [["Todo id", "todo.id"], ["Title", "todo.title"], ["Department", "todo.department"], ["Project", "todo.project"], ["Pull request", "pr"]].map(([l, v]) => `<button class="h-qa-var" type="button" title="Insert {{${v}}}">${ic("plus", 12)}<span>${l}</span></button>`).join("");
  return `<div class="h-qa-form">
<div class="h-qa-two"><div class="h-qa-fld"><label class="h-qa-fld__l" for="qa-n-${id}">Name</label><input id="qa-n-${id}" class="input input--secondary" type="text" value="Merge PR" maxlength="40"></div>
<div class="h-qa-fld"><span class="h-qa-fld__l">Icon</span><button class="h-qa-iconbtn" type="button" aria-haspopup="dialog" aria-label="Icon: pull request. Change">${ic("pr", 18)}${ic("chevdown", 14)}</button></div></div>
<div class="h-qa-fld"><label class="h-qa-fld__l" for="qa-p-${id}">Message to the agent</label><textarea id="qa-p-${id}" class="textarea textarea--secondary" rows="${phone ? 6 : 4}">${esc(MERGE_PROMPT)}</textarea><div class="h-qa-vars"><span class="h-qa-quiet">Insert</span>${insert}</div><p class="h-qa-hint">The Todo's id, title and link are always sent with it, and its department, project and pull request when it has them.</p></div>
<div class="h-qa-fld"><span class="h-qa-fld__l">Show when the Todo is</span>${statusPick(ctx, ["in_review"])}</div>
<div class="h-qa-fld"><span class="h-qa-fld__l">Send to</span>${selectBox(ic, "The Todo's agent", "Send to")}</div>
<div class="h-qa-sws">${k.sw(true, "Only when there is a pull request", { visible: true })}${k.sw(true, "Ask me before sending", { visible: true })}</div></div>`;
}
export function qaEditScreen(ctx) {
  const { k, ic } = helpers(ctx);
  return settings(ctx, `<section class="h-qa-set"><div class="h-qa-edith"><a class="h-qa-backl" href="${ctx.href("qa-settings")}">${ic("back", 16)}<span>Platform's actions</span></a></div>${editor(ctx)}
<footer class="h-qa-editf">${k.btn("Delete", { v: "danger-soft", sm: false, icon: ic("trash", 16) })}<span class="h-grow"></span>${k.btn("Cancel", { v: "tertiary", sm: false })}${k.btn("Save", { v: "primary", sm: false })}</footer></section>`);
}

// ================================================================ phone
function phone(ctx, { overlay = "", chip = "", scrim = true } = {}) {
  const { k, ic } = helpers(ctx);
  const { data } = ctx;
  const names = Object.fromEntries(data.boardColumns.map(c => [c.from, c.label]));
  const cols = ["in_review"].map(s => {
    const items = data.todos.filter(t => t.status === s);
    return `<section class="h-mcol" aria-label="${names[s]}"><header class="h-col__head">${k.glyph(s, 16)}<h2 class="h-col__t">${names[s]}</h2><span class="h-count">${items.length}</span></header><div class="h-mcol__list">${items.map(t => { const c = k.todoCard(t, { mobile: true }); return chip && t.id === "PLT-228" ? c.replace("</article>", `${chip}</article>`) : c; }).join("")}</div></section>`;
  }).join("");
  return `<div class="h-m h-m--board h-m--qa"><header class="h-mhead"><h1 class="h-mtitle"><button class="h-switcher h-switcher--m" type="button" aria-haspopup="menu">Everything${ic("chevdown", 22)}</button></h1>
<p class="h-sub h-num">${data.board.open} open · ${data.board.blocked} blocked</p>
<div class="h-mhead__row">${k.btn("Filters", { v: "tertiary", icon: ic("filter", 16) })}<span class="h-grow"></span>${k.tabs([{ label: "Board", selected: true }, { label: "List" }], { label: "Layout" })}</div>
<div class="h-coldots" role="tablist" aria-label="Columns">${data.boardColumns.map((c, i) => `<button class="h-coldot ${i === 3 ? "is-on" : ""}" role="tab" type="button" aria-selected="${i === 3}" aria-label="${c.label}"></button>`).join("")}</div></header>
<main class="h-mcols">${cols}</main>${k.tabBar("todos")}${overlay ? `<div class="h-qa-sheetwrap">${scrim ? '<div class="h-qa-scrim" aria-hidden="true"></div>' : ""}${overlay}</div>` : ""}</div>`;
}
const sheet = (ctx, title, body, { foot = "", sub = "", back = false, cls = "" } = {}) => {
  const { k, ic } = helpers(ctx);
  return `<section class="h-qa-sheet ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><span class="h-qa-grab" aria-hidden="true"></span><header class="h-qa-sheet__h">${back ? k.btn("Back", { v: "ghost", only: true, icon: ic("back", 20) }) : ""}<div class="h-qa-sheet__t"><h2 class="h-h3">${esc(title)}</h2>${sub ? `<p class="h-qa-quiet">${esc(sub)}</p>` : ""}</div>${k.btn("Close", { v: "ghost", only: true, icon: ic("x", 20) })}</header><div class="h-qa-sheet__b">${body}</div>${foot ? `<footer class="h-qa-sheet__f">${foot}</footer>` : ""}</section>`;
};
export function mQaSheetScreen(ctx) {
  const { ic } = helpers(ctx);
  return phone(ctx, { overlay: sheet(ctx, "Quick actions", `<div role="menu" aria-label="Quick actions for PLT-228">${placed(ic).replace("is-hot", "")}${sep}${item(EDIT, { icon: ic("settings", 16) })}</div>`, { sub: "PLT-228 · Rate-limit headers on public endpoints", back: true }) });
}
export function mQaConfirmScreen(ctx) {
  const { k, ic } = helpers(ctx);
  return phone(ctx, { overlay: sheet(ctx, "Merge PR for PLT-228?", `${facts(ctx)}${message(ctx)}${note("qa-note-m")}`, { sub: "This goes to Kavya as a message from you.", back: true, foot: k.btn("Merge PR", { v: "primary", sm: false, icon: ic("pr", 18) }) }) });
}
export function mQaResultScreen(ctx) {
  const { k, ic } = helpers(ctx);
  return phone(ctx, { chip: runChip(ctx, "replied"), overlay: sheet(ctx, "Kavya replied", `<p class="h-qa-pop__t">${esc(REPLY)}</p>`, { sub: "Merge PR · sent 14:02, replied 14:10", foot: `${k.btn("Mark done", { v: "primary", sm: false, icon: ic("check", 18) })}${k.btn("Open chat", { v: "tertiary", sm: false })}` }) });
}
export function mQaEditScreen(ctx) {
  const { k, ic } = helpers(ctx);
  return `<div class="h-m h-m--qaedit"><header class="h-mnav"><a class="h-mback" href="#" aria-label="Back to Platform's actions">${ic("back", 22)}<span>Platform</span></a><h1 class="h-qa-mt">Merge PR</h1>${k.btn("Save", { v: "primary" })}</header><main class="h-qa-mform">${editor(ctx, { phone: true })}${k.btn("Delete", { v: "danger-soft", sm: false, icon: ic("trash", 18) })}</main></div>`;
}

const css = px(String.raw`
/* ============ quick actions: menus ============ */
.h-card.is-qa-target{outline:2px solid var(--focus);outline-offset:-1px}
.h-qa-menu{position:fixed;z-index:20;color:var(--foreground)}
.h-qa-menu .popover__dialog{display:flex;flex-direction:column;padding:6px}
.h-qa-lbl{padding:6px var(--s2) var(--s1);font-size:var(--fs-xs);line-height:1rem;font-weight:500;color:var(--ink-2)}
.h-qa-sep{height:1px;margin:6px var(--s2);background:var(--separator)}
.h-qa-item{display:flex;align-items:center;gap:10px;width:100%;min-height:32px;padding:5px var(--s2);border:0;border-radius:var(--r-sm);background:none;font:inherit;font-size:.8125rem;line-height:1.25rem;color:var(--foreground);text-align:left;cursor:pointer}
.h-qa-item.has-sub{align-items:flex-start;padding:7px var(--s2)}
.h-qa-item:hover,.h-qa-item.is-open,.h-qa-item.is-hot{background:var(--default)}
.h-qa-item__i{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:20px;color:var(--ink-2)}
.h-qa-item__b{display:flex;flex-direction:column;min-width:0;flex:1}
.h-qa-item__t,.h-qa-item__s{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-qa-item__t{font-weight:500}
.h-qa-item__s{font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-qa-item__v{flex:none;font-size:var(--fs-xs);color:var(--ink-2)}
.h-qa-item>.ic{color:var(--ink-2)}
.h-qa-item.is-off{cursor:default;color:var(--ink-2)}
.h-qa-item.is-off:hover{background:none}
.h-qa-item.is-link .h-qa-item__t,.h-qa-item.is-link .ic{color:var(--accent-soft-foreground)}
.h-qa-note{display:flex;gap:10px;padding:var(--s2);font-size:.8125rem;line-height:1.25rem}
.h-qa-note .ic{margin:2px 1px 0;color:var(--ink-2)}
.h-qa-quiet{font-size:var(--fs-xs);line-height:1rem;font-weight:400;color:var(--ink-2)}
/* ============ dialogs ============ */
.h-qa-back{position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center}
.h-qa-dlg,.h-qa-run{display:flex;flex-direction:column;border-radius:var(--r-xl);background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow)}
.h-qa-dlg{width:500px;gap:var(--s5);padding:var(--s6)}
.h-qa-dlg__h{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s3)}
.h-qa-dlg__h .h-sub{margin-top:var(--s1)}
.h-qa-dlg__f{display:flex;justify-content:flex-end;gap:var(--s2)}
.h-qa-facts{display:grid;gap:var(--s2);margin:0;font-size:.8125rem;line-height:1.5rem}
.h-qa-facts>div{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:baseline}
.h-qa-facts dt{color:var(--ink-2)}
.h-qa-facts dd{display:flex;align-items:center;flex-wrap:wrap;gap:0 var(--s2);margin:0;min-width:0}
.h-qa-pr{font-size:.8125rem}
.h-qa-fld{display:flex;flex-direction:column;gap:6px;min-width:0}
.h-qa-fld__l{font-size:.8125rem;line-height:1.25rem;font-weight:600}
.h-qa-fld .input,.h-qa-fld .textarea{width:100%}
.h-qa-fld .textarea{resize:none;line-height:1.5}
.h-qa-msg{padding:var(--s3) var(--s4);border-radius:var(--r-md);background:var(--surface-secondary);font-size:.8125rem;line-height:1.35rem}
.h-qa-run{width:760px;overflow:hidden}
.h-qa-run__q{display:flex;align-items:center;gap:var(--s3);padding:var(--s3) var(--s4) var(--s3) var(--s3);border-bottom:1px solid var(--separator)}
.h-qa-run__q .search-field{flex:1}
.h-qa-run__b{display:grid;grid-template-columns:260px minmax(0,1fr);min-height:300px}
.h-qa-run__l{display:flex;flex-direction:column;gap:2px;padding:var(--s2)}
.h-qa-run__i{display:flex;align-items:flex-start;gap:10px;width:100%;padding:var(--s2) var(--s3);border:0;border-radius:var(--r-md);background:none;color:var(--foreground);font:inherit;font-size:.8125rem;line-height:1.25rem;text-align:left;cursor:pointer}
.h-qa-run__i .ic{margin-top:2px;color:var(--ink-2)}
.h-qa-run__i:hover,.h-qa-run__i.is-on{background:var(--default)}
.h-qa-run__p{display:flex;flex-direction:column;gap:var(--s5);padding:var(--s4) var(--s5);border-left:1px solid var(--separator)}
.h-qa-run__f{display:flex;align-items:center;gap:var(--s2);padding:var(--s3) var(--s4);border-top:1px solid var(--separator)}
/* ============ sent and replied ============ */
.h-qa-chip{display:inline-flex;align-items:center;align-self:flex-start;gap:4px;max-width:100%;min-height:26px;padding:3px 8px 3px 7px;border:0;border-radius:13px;font:inherit;font-size:var(--fs-xs);line-height:1rem;font-weight:500;cursor:pointer;white-space:nowrap}
.h-qa-chip .spinner{width:14px;height:14px}
.h-qa-chip--run,.h-qa-chip--new{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-qa-chip--wait{background:var(--default);color:var(--default-foreground)}
.h-qa-chip--bad{background:var(--danger-soft);color:var(--danger-soft-foreground)}
.h-qa-chip__n{min-width:0;overflow:hidden;text-overflow:ellipsis}
.h-qa-chip__s{flex:none;margin-left:-1px}
.h-qa-toast{position:fixed;z-index:20;left:50%;bottom:var(--s6);transform:translateX(-50%);display:flex;align-items:center;gap:var(--s3);padding:10px 10px 10px var(--s4);border-radius:var(--r-lg);background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow)}
.h-qa-toast>.ic{color:var(--success-soft-foreground)}
.h-qa-toast__t{display:flex;flex-direction:column;font-size:.8125rem;line-height:1.25rem;margin-right:var(--s3)}
.h-qa-toast__t span{font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2)}
.h-qa-pop{position:fixed;z-index:20;width:340px;color:var(--foreground)}
.h-qa-pop .popover__dialog{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s4)}
.h-qa-pop__h{display:flex;align-items:center;gap:10px}
.h-qa-pop__h p{display:flex;flex-direction:column;flex:1;font-size:.8125rem;line-height:1.25rem}
.h-qa-pop__t{font-size:var(--fs-sm);line-height:1.4rem}
.h-qa-pop__f{display:flex;gap:var(--s2)}
.h-qa-from{display:flex;align-items:center;gap:6px;margin-bottom:var(--s1);font-size:var(--fs-xs);line-height:1rem}
.h-qa-from span{color:var(--ink-2)}
.h-qa-umsg{align-self:stretch;margin:var(--s3) 0}
/* ============ settings ============ */
.h-qa-set{display:flex;flex-direction:column;gap:var(--s4)}
.h-qa-lead{max-width:60ch}
.h-qa-bar{display:flex;align-items:center;gap:var(--s2)}
.h-qa-bar__l{font-size:.8125rem;font-weight:600;margin-right:var(--s1)}
.h-qa-sel{min-width:200px;justify-content:space-between}
.h-qa-wide .h-qa-sel{min-width:240px}
.h-qa-anchor{position:relative}
.h-qa-where{position:absolute;z-index:20;left:0;top:calc(100% + 6px);width:320px;color:var(--foreground)}
.h-qa-where .popover__dialog{display:flex;flex-direction:column;gap:var(--s1);padding:var(--s2)}
.h-qa-where__l{display:flex;flex-direction:column;gap:var(--s1)}
.h-qa-opt{display:flex;align-items:center;gap:var(--s2);min-height:32px;padding:0 var(--s2);border-radius:var(--r-sm);font-size:.8125rem;font-weight:500;cursor:pointer}
.h-qa-opt.is-sub{padding-left:var(--s6);font-weight:400}
.h-qa-opt:hover,.h-qa-opt.is-on{background:var(--default)}
.h-qa-opt__n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-qa-list{overflow:hidden}
.h-qa-row{display:flex;align-items:center;gap:var(--s2);min-height:64px;padding:var(--s2) var(--s4) var(--s2) var(--s2)}
.h-qa-row+.h-qa-row{border-top:1px solid var(--separator)}
.h-qa-grip{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:32px;padding:0;border:0;background:none;color:var(--ink-2);cursor:grab}
.h-qa-row__i{flex:none;display:inline-flex;width:24px;color:var(--ink-2)}
.h-qa-row__m{display:flex;flex-direction:column;flex:1;min-width:0;padding:2px 0;border-radius:var(--r-sm)}
.h-qa-row__n{display:flex;align-items:center;gap:var(--s2);font-weight:500}
.h-qa-row__s{font-size:var(--fs-xs);line-height:1.1rem;color:var(--ink-2)}
.h-qa-row.is-off .h-qa-row__n{color:var(--ink-2)}
.h-qa-from-tag{padding:1px 8px;border-radius:9px;background:var(--default);color:var(--default-foreground);font-size:11px;line-height:1rem;font-weight:500}
.h-qa-hint{font-size:var(--fs-xs);line-height:1.1rem;color:var(--ink-2)}
.h-qa-backl{display:inline-flex;align-items:center;gap:var(--s1);min-height:32px;margin-left:-4px;font-size:.8125rem;font-weight:500;color:var(--accent-soft-foreground)}
.h-qa-form{display:flex;flex-direction:column;gap:var(--s5);max-width:600px}
.h-qa-two{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--s4)}
.h-qa-iconbtn{display:inline-flex;align-items:center;gap:var(--s2);height:36px;padding:0 var(--s3);border:0;border-radius:var(--r-md);background:var(--default);color:var(--default-foreground);cursor:pointer}
.h-qa-vars,.h-qa-picks,.h-qa-sws{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2)}
.h-qa-sws{flex-direction:column;align-items:flex-start;gap:var(--s3)}
.h-qa-var,.h-qa-pick{display:inline-flex;align-items:center;gap:6px;border:0;font:inherit;font-size:var(--fs-xs);font-weight:500;cursor:pointer}
.h-qa-var{height:26px;padding:0 10px 0 8px;border-radius:13px;background:var(--default);color:var(--default-foreground)}
.h-qa-pick{height:32px;padding:0 12px 0 10px;border-radius:16px;background:var(--default);color:var(--default-foreground)}
.h-qa-pick.is-on{background:var(--accent-soft);color:var(--accent-soft-foreground)}
.h-qa-editf{display:flex;align-items:center;gap:var(--s2);max-width:600px}
/* ============ phone ============ */
.h-m--qa{position:relative}
.h-qa-sheetwrap{position:absolute;inset:0;z-index:30}
.h-qa-scrim{position:absolute;inset:0;background:color-mix(in oklab,var(--foreground) 45%,transparent)}
[data-theme="dark"] .h-qa-scrim{background:color-mix(in oklab,var(--background) 75%,transparent)}
.h-qa-sheet{position:absolute;left:0;right:0;bottom:0;max-height:90%;display:flex;flex-direction:column;border-radius:var(--r-xl) var(--r-xl) 0 0;background:var(--overlay);color:var(--foreground);box-shadow:var(--overlay-shadow);overflow:hidden}
.h-qa-grab{align-self:center;width:36px;height:4px;margin:var(--s2) 0 var(--s1);border-radius:2px;background:var(--separator)}
.h-qa-sheet__h{display:flex;align-items:center;gap:var(--s1);padding:0 var(--s2) var(--s2) var(--s2)}
.h-qa-sheet__h .button{width:44px;height:44px}
.h-qa-sheet__t{flex:1;min-width:0;padding-left:var(--s2)}
.h-qa-sheet__t .h-qa-quiet{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-qa-sheet__b{display:flex;flex-direction:column;gap:var(--s5);padding:var(--s1) var(--s4) var(--s5);overflow:auto}
.h-qa-sheet__b>[role=menu]{margin:0 calc(var(--s2) * -1)}
.h-qa-sheet__f{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s3) var(--s4) var(--s6);border-top:1px solid var(--separator)}
.h-qa-sheet__f .button{width:100%;min-height:48px}
.h-m .h-qa-item{min-height:52px;font-size:var(--fs-md);gap:var(--s3)}
.h-m .h-qa-item__s{font-size:.8125rem;line-height:1.15rem}
.h-m .h-qa-facts,.h-m .h-qa-msg,.h-m .h-qa-pr{font-size:var(--fs-sm)}
.h-m .h-qa-facts{line-height:1.75rem}
.h-m .h-qa-pr{display:inline-flex;align-items:center;min-height:44px}
.h-m .h-qa-chip{min-height:44px;border-radius:22px;padding:0 14px 0 12px;font-size:.8125rem}
.h-m--qaedit{display:flex;flex-direction:column;height:100%}
.h-m--qaedit .h-mnav{padding-top:var(--s2);padding-right:var(--s4)}
.h-m--qaedit .h-mnav .button{min-height:44px}
.h-qa-mt{flex:1;text-align:center;font-size:var(--fs-md);font-weight:600}
.h-qa-mform{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:var(--s5);padding:var(--s4) var(--s4) var(--s8)}
.h-qa-mform .input,.h-qa-mform .h-qa-iconbtn,.h-qa-mform .h-qa-sel,.h-qa-mform .h-qa-var,.h-qa-mform .h-qa-pick,.h-qa-mform .switch,.h-qa-mform>.button{min-height:44px}
.h-qa-mform .h-qa-var,.h-qa-mform .h-qa-pick{border-radius:22px;padding:0 14px 0 12px;font-size:.8125rem}
.h-qa-mform .input,.h-qa-mform .textarea{font-size:var(--fs-md)}
.h-qa-mform .h-qa-sws{gap:0}
.h-qa-mform .select,.h-qa-mform .h-qa-sel{width:100%}
.h-qa-mform .h-qa-form{max-width:none;gap:var(--s4)}
`);

// index.mjs only gains lines (other branches edit it too), so these screens carry their own <style>.
const STYLE = `<style>${css}</style>`;
const own = fn => ctx => STYLE + fn(ctx);
export const screens = {
  "qa-menu": own(qaMenuScreen),
  "qa-inline": own(qaInlineScreen),
  "qa-runner": own(qaRunnerScreen),
  "qa-unavailable": own(qaUnavailableScreen),
  "qa-confirm": own(qaConfirmScreen),
  "qa-sent": own(qaSentScreen),
  "qa-result": own(qaResultScreen),
  "qa-failed": own(qaFailedScreen),
  "qa-settings": own(qaSettingsScreen),
  "qa-edit": own(qaEditScreen),
  "qa-project": own(qaProjectScreen),
  "qa-agent": own(qaAgentScreen),
  "qa-where": own(qaWhereScreen),
  "m-qa-sheet": own(mQaSheetScreen),
  "m-qa-confirm": own(mQaConfirmScreen),
  "m-qa-result": own(mQaResultScreen),
  "m-qa-edit": own(mQaEditScreen),
};
