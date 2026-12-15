import { kit, esc } from "./kit.mjs";
import { todoParts } from "./pages.mjs";
import { shell, openTabs } from "./shell.mjs";

const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, '<code class="h-code">$1</code>');
function md(text) {
  return text.split(/\n\n+/).map(block => {
    const lines = block.split("\n");
    if (lines.every(l => /^\d+\.\s/.test(l))) return `<ol class="h-ol">${lines.map(l => `<li>${inline(l.replace(/^\d+\.\s/, ""))}</li>`).join("")}</ol>`;
    return `<p>${inline(block)}</p>`;
  }).join("");
}

// Sample content the frozen data does not carry (reported as data gaps):
// the hover card's last line for s2, and the draft typed in chat-solo's composer.
export const LOCAL = {
  // the Triage chat as pane 2 shows it (v4.1); the frozen data has only its title, owner and unread count
  s2thread: [
    { who: "sam", time: "11:05", text: "The weekend digest skipped Saturday and Sunday again. Can you find out why?" },
    { text: "Looking at the digest job. It ran on both days, but each run returned zero tickets.", time: "11:31" },
    { text: "If yes, the backfill posts one digest per missed day, oldest first.", time: "11:40", unread: true },
  ],
  s2: { todo: "SUP-91", last: "Found it: the digest query only reads business days. The fix is ready; should I backfill last weekend's tickets too?", model: "Haiku", context: 18, when: "12m ago" },
  draft: "Once Bram's fixture lands, rerun the 60k export and post the timings here.",
  tz: "Europe/London",
};

export function chatParts(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, chip, btn, emo, P } = k;
  const C = data.composer, X = data.contextV4;

  // ---------------- chat list (280px, no Terminals section in v4) ----------------
  const row = r => {
    const pin = r.pinned ? `<span class="h-row__pin" role="img" aria-label="Pinned">${ic("pin", 12)}</span>` : "";
    if (r.startChat) return `<a class="h-row h-row--start" href="#">${emo(r.who, "sm")}<span class="h-row__t">Start a chat with ${k.first(r.who)}</span>${ic("plus", 14)}</a>`;
    return `<a class="h-row ${r.active ? "is-active" : ""} ${r.status === "unread" ? "is-unread" : ""}" href="${ctx.href("chat")}" ${r.active ? 'aria-current="true"' : ""}>${emo(r.who, "sm")}<span class="h-row__t">${esc(r.title)}</span>${r.team ? `<span class="h-row__n h-num" aria-label="${r.team} chats">${r.team}</span>` : ""}${pin}${k.dot(r.status)}${r.dept ? `<span class="h-dept-b">${r.dept}</span>` : ""}</a>`;
  };
  const section = s => s.collapsed
    ? `<section class="h-lsec"><button class="h-lsec__h h-lsec__h--btn" type="button" aria-expanded="false">${ic("chevron", 14)}<span>${s.title}</span><span class="h-lsec__c h-num">${s.count}</span></button></section>`
    : `<section class="h-lsec" aria-label="${s.title}"><h2 class="h-lsec__h">${s.title === "Team" ? ic("chevdown", 14) : ""}<span>${s.title}</span></h2>${s.rows.map(row).join("")}</section>`;
  const chatList = () => `<aside class="h-list surface" aria-label="Chats">
<div class="h-list__top">${k.tabs(data.chatList.modes.map(m => ({ label: m, selected: m === data.chatList.mode })), { label: "Chat list view", cls: "h-list__seg" })}
<div class="h-list__acts">${btn("New chat", { v: "ghost", only: true, icon: ic("pen", 16) })}${btn("Search chats", { v: "ghost", only: true, icon: ic("search", 16) })}${btn("Select chats", { v: "ghost", only: true, icon: ic("check", 16) })}</div></div>
<div class="h-list__scroll">${data.chatList.sections.map(section).join("")}
<a class="h-row h-row--link" href="${ctx.href("utility")}"><span class="h-row__ic">${ic("cron", 16)}</span><span class="h-row__t">Scheduled</span>${ic("chevron", 14)}</a></div>
</aside>`;

  // ---------------- tabs: the chat screen's two panes, grouped by Todo ----------------
  const groups = { "PLT-214": { label: "PLT-214", tone: "blue", title: "Nightly export times out on large tenants" } };
  const [p1, p2] = data.panes;
  const paneL = { focused: true, groups, more: 2, tabs: [
    { ...p1.tabs[0] },
    { ...p1.tabs[1], group: "PLT-214" },
    { ...p1.tabs[2], group: "PLT-214" },
  ]};
  const paneR = { groups, tabs: [
    { ...p2.tabs[0], group: "PLT-214" },
    { ...p2.tabs[1], unread: 2 },
  ]};

  // ---------------- Todo links (chat header + inspector top) ----------------
  const T = data.sessionTodos.s1;
  const main = T.find(t => t.role === "main"), ment = T.filter(t => t.role === "mentioned");
  const todoHref = id => id === data.todoDetail.id ? ctx.href("todo") : "#";
  const todoLinks = ({ compact = false } = {}) => `<nav class="h-tlinks" aria-label="Todos for this chat">
<a class="h-tlink h-tlink--main" href="${todoHref(main.id)}" title="Main Todo: ${esc(main.title)}">${k.glyph(main.status, 14)}<span class="h-tlink__id h-mono">${main.id}</span>${compact ? "" : `<span class="h-tlink__t">${esc(main.title)}</span>`}</a>
<span class="h-tlinks__k">Mentioned on</span>${ment.map(t => `<a class="h-tlink" href="#" title="${esc(t.title)} · ${esc(t.via)}">${k.glyph(t.status, 14)}<span class="h-tlink__id h-mono">${t.id}</span></a>`).join("")}</nav>`;

  // ---------------- the context inspector (Orca-style, right of the chat pane) ----------------
  const isec = (key, icon, title, summary, body, open) => `<section class="h-isec ${open ? "is-open" : ""}" aria-label="${title}"><h3 class="h-isec__hh"><button class="h-isec__h" type="button" aria-expanded="${open}"><span class="h-isec__ic">${ic(icon, 16)}</span><span class="h-isec__t">${title}</span><span class="h-isec__s">${summary}</span>${ic(open ? "chevdown" : "chevron", 14, 'class="ic h-isec__chev"')}</button></h3>${open ? `<div class="h-isec__b">${body}</div>` : ""}</section>`;
  const W = X.window, M = X.model, WS = X.workspace;
  const SEG = ["sys", "files", "conv", "team"];
  const tok = s => parseFloat(s);
  const size = tok(W.size);
  const secTodos = `<ul class="h-itodos">
<li><a class="h-itodo h-itodo--main" href="${todoHref(main.id)}">${k.glyph(main.status, 16)}<span class="h-itodo__b"><span class="h-itodo__r"><span class="h-mono h-itodo__id">${main.id}</span><span class="h-itag">Main</span><span class="h-itodo__st">${k.ST[main.status].label}</span></span><span class="h-itodo__t">${esc(main.title)}</span></span></a></li>
${ment.map(t => `<li><a class="h-itodo h-itodo--ment" href="#" title="${esc(t.title)} · ${esc(t.via)}">${k.glyph(t.status, 16)}<span class="h-mono h-itodo__id">${t.id}</span><span class="h-itodo__t1">${esc(t.title)}</span></a></li>`).join("")}</ul>`;
  const secModel = `<dl class="h-ikv">
<div><dt>Engine</dt><dd>${M.engine}</dd></div>
<div><dt>Model</dt><dd class="h-ikv__m"><span><span class="h-model__s" aria-hidden="true">✦</span> ${M.model}</span><button class="h-link" type="button">Switch…</button></dd></div>
<div><dt>Effort</dt><dd><span class="h-effort" role="radiogroup" aria-label="Effort">${["Low", "Medium", "High"].map(e => `<button type="button" role="radio" aria-checked="${e === M.effort}" class="${e === M.effort ? "is-on" : ""}">${e}</button>`).join("")}</span></dd></div>
<div><dt>Fallback</dt><dd>${M.fallback}</dd></div>
<div><dt>Profile</dt><dd>${M.profile}</dd></div></dl>`;
  const secWindow = `<div class="h-cw"><p class="h-cw__h"><strong class="h-num">${W.used}</strong><span class="h-num"> of ${W.size} tokens</span><span class="h-cw__pct h-num">${W.usedPct}%</span></p>
<div class="h-cwbar" role="img" aria-label="Context ${W.usedPct}% used: ${W.breakdown.map(b => `${b.label} ${b.tokens}`).join(", ")}">${W.breakdown.map((b, i) => `<span class="h-cwbar__s h-cwbar__s--${SEG[i]}" style="width:${(tok(b.tokens) / size * 100).toFixed(1)}%"></span>`).join("")}<span class="h-cwbar__mark" style="left:80%" title="Auto-compact ${W.autoCompact}"></span></div>
<ul class="h-cwleg">${W.breakdown.map((b, i) => `<li><i class="h-cwbar__s--${SEG[i]}" aria-hidden="true"></i><span>${b.label}</span><span class="h-num">${b.tokens}</span></li>`).join("")}</ul>
<div class="h-irow h-irow--split"><span class="h-quiet h-fs12">Auto-compact ${W.autoCompact}</span>${btn("Compact now", { v: "secondary", cls: "h-ibtn" })}</div></div>`;
  const FST = { editing: ["Editing", k.spinner("accent", "Editing")], edited: ["Edited", `<span class="h-st h-st--accent">${ic("edit", 14)}</span>`], read: ["Read", `<span class="h-st h-st--muted">${ic("eye", 14)}</span>`] };
  const secWorkspace = `<div class="h-ws"><p class="h-ws__b">${ic("branch", 14)}<code class="h-mono h-ws__br">${WS.branch}</code></p>
<p class="h-ws__m"><span class="h-wsc h-num">${ic("up", 12)}${WS.ahead} ahead of ${WS.base}</span><span class="h-wsc h-wsc--warn h-num">${WS.dirty} uncommitted</span><span class="h-mono h-quiet h-ws__cwd">${WS.cwd}</span></p>
<ul class="h-wsf">${X.files.map(f => `<li title="${FST[f.state][0]}: ${esc(f.path)}"><span class="h-wsf__st" role="img" aria-label="${FST[f.state][0]}">${FST[f.state][1]}</span><span class="h-mono h-wsf__p">${esc(f.path.replace("src/export/", ""))}</span>${f.add != null ? `<span class="h-diff"><span class="h-diff__a">+${f.add}</span><span class="h-diff__d">&minus;${f.del}</span></span>` : `<span class="h-wsf__r">${FST[f.state][0]}</span>`}</li>`).join("")}</ul></div>`;
  const secTeam = `<ul class="h-iteam">${X.teammates.map(t => `<li><button class="h-iteam__r" type="button" aria-label="Open ${P[t.who].name}'s thread in Thread Peek">${emo(t.who, "sm")}<span class="h-iteam__b"><span class="h-iteam__n">${k.first(t.who)}</span><span class="h-iteam__t">${esc(t.title)}</span></span>${chip(t.state, { tone: "accent", icon: k.spinner("accent", "Working") })}</button></li>`).join("")}</ul>`;
  // the chat's own attachments plus the attachment on its main Todo (PLT-214's memory profile), which opens in the image tab
  const VF = data.viewer.file;
  const atts = [...X.attachments.map(a => ({ ...a, href: "#" })), { name: VF.name, size: VF.size, kind: "image", href: ctx.href("viewer"), from: VF.todo }];
  const secFiles = `<ul class="h-iatt">${atts.map(a => `<li><a class="h-file h-file--row" href="${a.href}" ${a.from ? `title="From ${a.from}: opens in a tab beside the chat"` : ""}>${ic(a.kind === "image" ? "image" : "file", 16)}<span class="h-file__n h-mono">${esc(a.name)}</span><span class="h-file__s h-num">${a.size}</span></a></li>`).join("")}</ul>`;
  const secSkills = `<div class="h-chips">${X.skills.map(s => chip(s, { tone: "default", icon: ic("skills", 12) })).join("")}</div>
<dl class="h-ikv h-ikv--tight"><div><dt>MCP</dt><dd>${X.tools.mcp}</dd></div><div><dt>Allowed</dt><dd class="h-mono h-fs12">${X.tools.allowed}</dd></div></dl>`;
  const secSpend = `<dl class="h-spend"><div><dt>This turn</dt><dd class="h-num">${X.spend.turn}</dd></div><div><dt>Session</dt><dd class="h-num">${X.spend.session}</dd></div><div><dt>Todo PLT-214</dt><dd class="h-num">${X.spend.todo}</dd></div></dl>`;
  const S = data.scheduledMessages;
  const secSched = `<ul class="h-isched">${S.map(m => `<li class="h-isched__r"><p class="h-isched__h">${ic("clock", 14)}<strong class="h-num">${m.atLong}</strong><span class="h-isched__a"><button class="h-link" type="button">Edit</button><button class="h-link" type="button">Send now</button><button class="h-link h-link--danger" type="button">Cancel</button></span></p><p class="h-isched__t">${esc(m.text)}</p></li>`).join("")}</ul>`;
  const inspector = ({ open = [], cls = "" } = {}) => {
    const o = key => open.includes(key);
    return `<aside class="h-insp ${cls}" aria-label="Context inspector">
<header class="h-insp__h"><h2 class="h-insp__t">Context</h2><span class="h-insp__turn">${k.dot("running")}<span>${X.turn.state} · ${X.turn.elapsed}</span></span><button class="h-pbtn" type="button" aria-label="Collapse the inspector" title="Collapse (⌘.)">${ic("panelRight", 16)}</button></header>
<div class="h-insp__scroll">
${isec("todos", "listTodo", "Todos", `${T.length}`, secTodos, o("todos"))}
${isec("model", "sparkle", "Model", `${M.model} · ${M.effort}`, secModel, o("model"))}
${isec("window", "gauge", "Context window", `${W.usedPct}%`, secWindow, o("window"))}
${isec("workspace", "branch", "Workspace", `${X.files.filter(f => f.add != null).length} changed`, secWorkspace, o("workspace"))}
${isec("team", "org", "Teammates", `${X.teammates.length} working`, secTeam, o("team"))}
${isec("files", "paperclip", "Attachments", `${atts.length}`, secFiles, o("files"))}
${isec("skills", "skills", "Skills and tools", `${X.skills.length} skills`, secSkills, o("skills"))}
${isec("spend", "coins", "Spend", X.spend.session, secSpend, o("spend"))}
${isec("sched", "clock", "Scheduled sends", `${S.length}`, secSched, o("sched"))}
</div></aside>`;
  };

  // ---------------- thread (as v3) ----------------
  const toolIcon = { Read: "file", Bash: "terminal", Edit: "edit" };
  const diff = d => d ? `<span class="h-diff"><span class="h-diff__a">+${d.add}</span><span class="h-diff__d">&minus;${d.del}</span></span>` : "";
  const dur = ms => ms == null ? "" : `<span class="h-tool__ms h-num">${ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : ms + "ms"}</span>`;
  const tool = (b, o = {}) => {
    if (b.status === "running") return `<div class="h-used is-running">${k.spinner("accent", "Running")}<span class="h-used__v">${b.name}</span><code class="h-used__t">${esc(b.target)}</code>${diff(b.diff)}<span class="h-used__run">Running…</span></div>`;
    if (b.failed && o.collapseFailed) return `<button class="h-used" type="button" aria-expanded="false"><span class="h-used__ic">${ic(toolIcon[b.name], 16)}</span><span class="h-used__v">Used ${b.name}</span><code class="h-used__t">${esc(b.target)}</code>${chip("Failed", { tone: "danger", icon: ic("failed", 12) })}</button>`;
    if (b.failed) {
      const lines = b.output.split("\n");
      return `<div class="card h-toolcard" role="group" aria-label="Used ${b.name}, failed">
<div class="h-toolcard__h"><span class="h-used__ic">${ic(toolIcon[b.name], 16)}</span><span class="h-used__v">Used ${b.name}</span><code class="h-used__t" title="Command">${esc(b.target)}</code>${btn("Copy command", { v: "ghost", only: true, icon: ic("copy", 14), cls: "h-tiny" })}${chip("Failed", { tone: "danger", icon: ic("failed", 12) })}${o.compact ? "" : dur(b.ms)}${btn("Collapse", { v: "ghost", only: true, icon: ic("chevup", 14), cls: "h-tiny" })}</div>
<div class="h-block h-block--res"><span class="h-block__k">Result</span>${btn("Copy result", { v: "ghost", only: true, icon: ic("copy", 14), cls: "h-tiny h-block__copy" })}<pre class="h-pre" tabindex="0">${esc(lines.slice(0, 3).join("\n"))}</pre><button class="h-more" type="button">Show ${lines.length - 3} more lines</button></div></div>`;
    }
    return `<button class="h-used" type="button" aria-expanded="false"><span class="h-used__ic">${ic(toolIcon[b.name], 16)}</span><span class="h-used__v">Used ${b.name}</span><code class="h-used__t">${esc(b.target)}</code>${diff(b.diff)}${dur(b.ms)}</button>`;
  };
  const thought = b => `<details class="h-thought"><summary>${ic("brain", 16)}<span>Thought for ${b.duration}</span>${ic("chevron", 14)}</summary><p class="h-thought__t">${esc(b.text)}</p></details>`;
  const user = (m, time) => `<div class="h-umsg"><div class="h-bubble" title="${P[m.who].name} · ${time}">${esc(m.text)}</div></div>`;
  const E = data.earlierTurn;
  const deleg = d => `<button class="h-deleg" type="button" aria-label="Open ${P[d.to].name}'s thread in Thread Peek">${emo(d.to, "sm")}<span class="h-deleg__b"><span class="h-deleg__h"><strong>${P[d.to].name}</strong><span class="h-deleg__t">${esc(d.title)}</span></span><span class="h-deleg__n">${esc(d.note)}</span></span>${chip(d.state, { tone: "accent", icon: k.spinner("accent", "Working") })}${ic("chevron", 16)}</button>`;
  const actions = `<div class="h-acts">${btn("Copy", { v: "ghost", icon: ic("copy", 14) })}${btn("Read aloud", { v: "ghost", icon: ic("speaker", 14) })}${btn("Retry", { v: "ghost", icon: ic("redo", 14) })}</div>`;
  const fold = () => `<button class="h-fold" type="button" aria-expanded="false" aria-label="${E.fold.summary}. Show the work">${ic("settings", 14)}<span>${E.fold.summary.split(" · ").join('<i class="h-fold__sep" aria-hidden="true"></i>')}</span>${ic("chevron", 14)}</button>`;
  const earlier = (opts = {}) => `${opts.skipUser ? "" : user(E.user, E.user.time)}
${fold()}
${deleg(E.delegation)}
<div class="h-prose">${md(E.answer)}</div>${actions}`;
  const running = (o = {}) => data.chat.messages.map(m => m.role === "user"
    ? `${o.mobile || o.compact ? "" : `<div class="h-divider" role="separator"><span>Today ${m.time}</span></div>`}${user(m, m.time)}`
    : `<div class="h-turn">${m.blocks.map(b => b.type === "thinking" ? thought(b) : b.type === "text" ? `<div class="h-prose">${md(b.text)}</div>` : tool(b, { collapseFailed: o.mobile || o.compact, compact: o.compact })).join("")}</div>`).join("");

  // ---------------- above the composer: scheduled sends + the queue ----------------
  const scheduled = ({ mobile = false, labels = false } = {}) => mobile
    ? `<button class="h-msched" type="button" aria-label="${S.length} scheduled messages, next ${S[0].at}. Show them">${ic("clock", 16)}<span><strong>${S.length} scheduled</strong> · next ${S[0].at}</span>${ic("chevron", 14)}</button>`
    : `<section class="h-sched ${labels ? "" : "h-sched--compact"}" aria-label="${S.length} scheduled messages">${labels ? `<header class="h-sched__h">${ic("clock", 14)}<span class="h-num">${S.length} scheduled</span><span class="h-grow"></span><button class="h-link" type="button">View all</button></header>` : ""}
<ul class="h-sched__l">${S.map(m => `<li class="h-sched__r">${labels ? "" : `<span class="h-sched__ic" role="img" aria-label="Scheduled">${ic("clock", 14)}</span>`}<span class="h-sched__at h-num">${m.at}</span><span class="h-sched__t" title="${esc(m.text)}">${esc(m.text)}</span><span class="h-sched__a">${labels
      ? `<button class="h-link" type="button">Edit</button><button class="h-link" type="button">Send now</button><button class="h-link h-link--danger" type="button">Cancel</button>`
      : `${btn("Edit scheduled message", { v: "ghost", only: true, icon: ic("edit", 14), cls: "h-tiny" })}${btn("Send now", { v: "ghost", only: true, icon: ic("send", 14), cls: "h-tiny" })}${btn("Cancel scheduled message", { v: "ghost", only: true, icon: ic("x", 14), cls: "h-tiny" })}`}</span></li>`).join("")}</ul></section>`;
  const queued = (o = {}) => `<div class="h-queue">${o.bar ? `<div class="h-queue__bar">${ic("clock", 14)}<span class="h-num">${C.queuedCount} queued</span><span class="h-grow"></span><button class="h-link" type="button">Send all now</button></div>` : ""}
<div class="h-qcard"><span class="h-qcard__k">Queued</span><p class="h-qcard__t">${esc(data.chat.queued)}</p><span class="h-qcard__a">${btn("Edit queued message", { v: "ghost", only: true, icon: ic("edit", 14), cls: "h-tiny" })}${btn("Move to front", { v: "ghost", only: true, icon: ic("front", 14), cls: "h-tiny" })}${btn("Drop queued message", { v: "ghost", only: true, icon: ic("trash", 14), cls: "h-tiny" })}</span></div></div>`;

  // ---------------- the pared-down composer: attach, text, Queue / Send now, voice, stop, schedule, send ----------------
  const composer = ({ mobile = false, draft = "", schedOpen = false } = {}) => `<form class="h-composer ${mobile ? "h-composer--m" : ""}" onsubmit="return false">
<input class="h-composer__in" type="text" placeholder="${esc(C.placeholder)}" ${draft ? `value="${esc(draft)}"` : ""} aria-label="Message" autocomplete="off">
<div class="h-composer__bar">${btn("Attach", { v: "ghost", only: true, icon: ic("plus", 18), cls: "h-cbtn" })}
<span class="h-grow"></span>
<div class="h-composer__mode" title="${C.hint}">${mobile ? "" : `<span class="h-composer__k">Next:</span>`}${k.tabs(C.modes.map(m => ({ label: m, selected: m === C.mode })), { label: "Next message", cls: "h-mini" })}</div>
${btn("Voice", { v: "ghost", only: true, icon: ic("mic", 18), cls: "h-cbtn" })}
<button class="button button--secondary button--icon-only h-stop" type="button" aria-label="Stop the reply" title="Stop">${ic("square", 14)}</button>
<span class="h-sendgrp"><button class="button button--primary button--icon-only h-send" type="button" aria-label="${C.mode === "Queue" ? "Queue message" : "Send"}">${ic("up", 16)}</button><button class="h-sendsched ${schedOpen ? "is-open" : ""}" type="button" aria-haspopup="dialog" aria-expanded="${schedOpen}" aria-label="Schedule message…" title="Schedule message…">${ic("clock", 16)}</button></span>
</div></form>`;

  // the Schedule message popover (opened from the clock beside send)
  const P2 = data.schedulePresets;
  const PRESET_AT = ["12:50", "Fri 18:00", "Sat 09:00", "Mon 09:00", ""];
  const schedPop = () => `<div class="popover h-spop" role="dialog" aria-label="Schedule message"><div class="popover__dialog">
<header class="h-spop__h"><strong>Schedule message</strong><span class="h-quiet h-fs12">Sends to Kavya at the time you pick</span></header>
<ul class="h-spop__l" role="listbox" aria-label="When">${P2.map((p, i) => `<li><button class="h-spop__o ${i === 1 ? "is-sel" : ""}" type="button" role="option" aria-selected="${i === 1}">${ic(i === 4 ? "calendar" : "clock", 16)}<span>${esc(p)}</span><span class="h-spop__at h-num">${PRESET_AT[i]}</span>${i === 1 ? ic("check", 14) : ""}</button></li>`).join("")}</ul>
<div class="h-spop__dt"><label class="h-spop__f"><span>Date</span><input class="input input--secondary" type="text" value="Fri, Dec 13" aria-label="Date"></label><label class="h-spop__f h-spop__f--t"><span>Time</span><input class="input input--secondary h-num" type="text" value="18:00" aria-label="Time"></label></div>
<p class="h-spop__tz">${ic("globe", 14)}<span>${LOCAL.tz} · if a turn is running then, it is queued</span></p>
<footer class="h-spop__f2">${btn("Cancel", { v: "tertiary" })}${btn("Schedule for 18:00", { v: "primary", icon: ic("clock", 14) })}</footer></div></div>`;

  // hover preview card on the right pane's "Triage digest" tab
  // the hover card previews a chat tab before you switch to it. s1 = the Nightly export chat (from the data), s2 = Triage (LOCAL).
  const hoverCard = (style, { chat = "s1" } = {}) => {
    let row, sub, last, todo, state, meta, badge;
    if (chat === "s2") {
      row = data.chatList.sections[1].rows.find(r => r.id === "s2"); const H = LOCAL.s2;
      sub = `${P[row.who].name} · ${H.when}`; last = H.last; todo = data.todos.find(x => x.id === H.todo); state = "Waiting for you";
      meta = `${H.model} · ${H.context}% context`; badge = `<span class="h-tbadge" role="img" aria-label="2 unread">2</span>`;
    } else {
      row = data.chatList.sections[1].rows.find(r => r.id === "s1"); const X = data.contextV4;
      const texts = data.chat.messages.filter(m => m.role !== "user").flatMap(m => m.blocks.filter(b => b.type === "text"));
      sub = `${P[row.who].name} · running`; last = texts[texts.length - 1].text.replace(/\*\*|`/g, "").replace(/\s*\n+\s*(\d\.\s*)?/g, " "); if (last.length > 110) last = last.slice(0, 110).replace(/\s+\S*$/, "") + "…"; todo = data.todos.find(x => x.id === data.todoDetail.id); state = "In progress";
      meta = `${X.model.model} · ${X.window.usedPct}% context`; badge = k.spinner("accent", "Running");
    }
    return `<div class="h-hcard" role="tooltip" style="${style}">
<div class="h-hcard__h">${emo(row.who, "sm")}<span class="h-hcard__tt"><span class="h-hcard__t">${esc(row.title)}</span><span class="h-hcard__s">${sub}</span></span>${badge}</div>
<p class="h-hcard__q">${esc(last)}</p>
<div class="h-hcard__m"><a class="h-tlink" href="${todo.id === data.todoDetail.id ? ctx.href("todo") : "#"}">${k.glyph(todo.status, 14)}<span class="h-tlink__id h-mono">${todo.id}</span></a><span>${state}</span><span class="h-hcard__k h-num">${meta}</span></div>
<div class="h-hcard__a">${btn("Open beside", { v: "secondary", icon: ic("split", 14) })}${btn("Pin tab", { v: "tertiary", icon: ic("pin", 14) })}</div></div>`;
  };

  return { hoverCard, k, chatList, paneL, paneR, groups, todoLinks, inspector, earlier, running, fold, scheduled, queued, composer, schedPop, deleg, md, user, tool };
}

// ================================================================ the Triage chat at pane width (pane 2's default tab)
export function triagePaneBody(ctx) {
  const c = chatParts(ctx);
  const { k } = c;
  const { data } = ctx;
  const { ic, emo } = k;
  const T = LOCAL.s2thread, H = LOCAL.s2;
  const sup = data.todos.find(x => x.id === H.todo);
  const amsg = (m, unread) => `<div class="h-tri__m ${unread ? "is-new" : ""}">${emo("oskar", "sm")}<div class="h-prose">${c.md(m.text)}</div></div>`;
  return `<div class="h-tri"><div class="h-chead h-tri__head"><h1 class="h-tri__t">${esc(data.panes[1].tabs[1].title)}</h1><a class="h-tlink h-tlink--main" href="#" title="Main Todo: ${esc(sup.title)}">${k.glyph(sup.status, 14)}<span class="h-tlink__id h-mono">${sup.id}</span><span class="h-tlink__t">${esc(sup.title)}</span></a></div>
<div class="h-thread__scroll"><div class="h-thread__col">${c.user(T[0], T[0].time)}${amsg(T[1])}
<div class="h-divider h-divider--new" role="separator"><span>2 new</span></div>${amsg({ text: H.last })}${amsg(T[2], true)}</div></div>
<div class="h-thread__foot"><form class="h-tri__in" onsubmit="return false"><input class="h-tri__f" type="text" aria-label="Reply to Oskar" placeholder="Reply to Oskar…" autocomplete="off">${k.btn("Send", { v: "primary", only: true, icon: ic("up", 16) })}</form></div></div>`;
}

// ================================================================ chat: the split work area
// Nightly export chat pane body (thread, composer, inspector), shared by the chat screen and the Calendar sidebar screen.
export function chatPaneBody(ctx) {
  const c = chatParts(ctx);
  return `<div class="h-cpane"><div class="h-thread"><div class="h-chead">${c.todoLinks({ compact: true })}</div><div class="h-thread__scroll"><div class="h-thread__col">${c.earlier({ skipUser: true })}${c.running({ compact: true })}</div></div>
<div class="h-thread__foot">${c.scheduled()}${c.queued()}${c.composer()}</div></div>
${c.inspector({ open: ["todos", "model", "window"] })}</div>`;
}
export function chatScreen(ctx) {
  const c = chatParts(ctx);
  return shell(ctx, { rail: "chat", sidebar: c.chatList(), a1: "chat", focus: 1, body1: chatPaneBody(ctx), label1: "Nightly export streaming", cls1: "h-pane--chat" });
}

// ================================================================ chat-solo: one pane, inspector, schedule popover, drag to split
export function chatSoloScreen(ctx) {
  const c = chatParts(ctx);
  const { k } = c;
  const { data } = ctx;
  const { ic, btn, emo } = k;
  const S = data.chat.session;
  const head = `<header class="h-solohead"><div class="h-solohead__l"><h1 class="h-solohead__t"><span class="h-solohead__id h-mono">#4f2a</span>${esc(S.title)}</h1>${c.todoLinks()}</div>
<div class="h-pill" role="group" aria-label="Chat actions"><button class="button button--ghost button--sm" type="button">${ic("pen", 16)}<span>New chat</span>${k.kbd("N", "Shortcut")}</button><span class="h-pill__sep" aria-hidden="true"></span>${btn("More actions", { v: "ghost", only: true, icon: ic("more", 16) })}</div></header>`;
  const D = data.dragSplit;
  const drag = `<div class="h-drop" aria-hidden="true"><div class="h-drop__rect"><span class="h-drop__label">${ic("split", 18)}${D.hint}</span><span class="h-drop__sub">New pane · a third of the width</span></div></div>
<div class="h-ghost" aria-hidden="true">${emo("bram", "sm")}<span>${esc(D.dragging)}</span></div>`;
  // v4.1: the same open-tab set, with the layout set to Single, so pane 2's tabs join pane 1's strip
  const { p1, p2 } = openTabs(ctx, { a1: "chat", a2: "", focus: 1 });
  const one = { ...p1, tabs: [...p1.tabs, ...p2.tabs] };
  const pane = `<section class="h-pane h-pane--solo surface is-focused" aria-label="Pane 1: Nightly export streaming">${k.strip(one, { back: false, session: false, add: true, layout: true })}
<div class="h-cpane"><div class="h-thread">${head}<div class="h-thread__scroll h-thread__scroll--top"><div class="h-thread__col">${c.earlier()}${c.running()}</div></div>
<div class="h-thread__foot">${c.scheduled({ labels: true })}${c.queued()}<div class="h-composerwrap">${c.composer({ draft: LOCAL.draft, schedOpen: true })}${c.schedPop()}</div></div></div>
${c.inspector({ open: ["workspace", "team", "files", "spend"], cls: "h-insp--solo" })}</div></section>`;
  return `<div class="h-app h-app--chat is-dragging">${k.rail("chat", { chat: true })}${c.chatList()}<div class="h-work h-work--solo">${pane}${drag}</div></div>`;
}

// ================================================================ mobile chat
export function mChatScreen(ctx) {
  const c = chatParts(ctx);
  const { k } = c;
  const { data } = ctx;
  const { ic, btn } = k;
  const S = data.chat.session, X = data.contextV4;
  const T = data.sessionTodos.s1, main = T[0];
  // v4.1: the phone has no panes, but its open-tab strip carries the same mixed set as the desktop strips
  // (chat, console, Todo, image, app tabs), in one row. Each tab opens its phone screen where one is mocked.
  const { p1, p2 } = openTabs(ctx, { a1: "chat", a2: "", focus: 1, cal: true });
  const MHREF = { todos: "m-board", calendar: "m-calendar", console: "m-console", todo: "m-todo", image: "m-viewer", chat: "m-chat" };
  const pick = key => [...p1.tabs, ...p2.tabs].find(t => t.key === key);
  const order = ["chat", "console", "settings", "triage", "todo", "image", "todos", "calendar"].map(pick).map(t => ({ ...t, href: MHREF[t.key] ? ctx.href(MHREF[t.key]) : "#" }));
  const KIND = { todo: "listTodo", image: "image", log: "file", console: "terminal", calendar: "calendar" };
  const lead = t => t.kind === "chat" ? `<span class="h-tl h-tl--emo ${t.status === "running" ? "is-running" : ""}" aria-hidden="true"><span class="h-tl__e">${data.avatar[t.who]}</span></span>`
    : `<span class="h-tl ${t.status === "running" ? "is-running" : ""}" aria-hidden="true">${ic(t.kind === "app" ? t.icon : KIND[t.kind], 16)}</span>`;
  const mtab = t => `<a class="h-mstab ${t.active ? "is-active" : ""} ${t.unread ? "is-unread" : ""}" role="tab" href="${t.href}" aria-selected="${!!t.active}">${lead(t)}<span class="h-mstab__t ${t.kind === "todo" || t.kind === "image" ? "h-mono" : ""}">${esc(t.title)}</span>${t.status === "running" ? '<span class="h-sr">, running</span>' : ""}${t.unread ? `<span class="h-tbadge" role="img" aria-label="${t.unread} unread">${t.unread}</span>` : ""}</a>`;
  return `<div class="h-m h-m--chat">
<header class="h-mnav">${btn("Back to chats", { v: "ghost", only: true, icon: ic("back", 22) })}<h1 class="h-mnav__t">${esc(S.title)}</h1>${btn("New chat", { v: "ghost", only: true, icon: ic("pen", 20) })}${btn("More actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>
<div class="h-mlinks"><a class="h-tlink h-tlink--main h-tlink--m" href="${ctx.href("m-todo")}" title="Main Todo: ${esc(main.title)}">${k.glyph(main.status, 14)}<span class="h-tlink__id h-mono">${main.id}</span><span class="h-tlink__t">${esc(main.title)}</span></a><button class="h-tlink h-tlink--more" type="button" aria-label="2 more Todos this chat was mentioned on">+${T.length - 1}</button></div>
<div class="h-mstrip" role="tablist" aria-label="Open tabs">${order.map(mtab).join("")}</div>
<button class="h-mctx" type="button" aria-haspopup="dialog" aria-label="Context: ${X.model.model}, ${X.model.effort} effort, ${X.window.usedPct}% of the context window, branch ${X.workspace.branch}. Open the context sheet"><span class="h-model__s" aria-hidden="true">✦</span><span>${X.model.model} · ${X.model.effort}</span><span class="h-mctx__sep" aria-hidden="true"></span>${k.ring(X.window.usedPct, 16)}<span class="h-num">${X.window.usedPct}%</span><span class="h-mctx__sep" aria-hidden="true"></span>${ic("branch", 14)}<span class="h-mono h-mctx__br">${X.workspace.branch}</span>${ic("chevron", 14)}</button>
<main class="h-mthread"><div class="h-thread__col">${c.fold()}
${c.running({ mobile: true })}</div></main>
<footer class="h-mfoot">${c.scheduled({ mobile: true })}${c.queued()}${c.composer({ mobile: true })}</footer>
</div>`;
}
