// The nine screens, for one card variant. Everything outside the decision card is the Hero · Advanced baseline,
// reused by import (kit, chat and Todo builders, the shared tab set), with only the sample state changed:
// PLT-214 is Blocked, waiting on the operator, and Kavya's session is idle, asking.
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { chatParts, triagePaneBody } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/chat.mjs";
import { todoParts } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/pages.mjs";
import { openTabs } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/shell.mjs";
import { makeCards } from "./cards.mjs";
import { MAIN, PAGE, WITHDRAWN, PROSE } from "./sample.mjs";

const GUTTER = `<div class="h-gutter" role="separator" aria-orientation="vertical" aria-label="Resize panes" aria-valuenow="67" tabindex="0"><span class="h-gutter__grip" aria-hidden="true"></span></div>`;

// the sample world with PLT-214 blocked on a decision and Kavya's session idle
function blocked(ctx) {
  const d = ctx.data;
  return {
    ...ctx,
    data: {
      ...d,
      sessionTodos: { ...d.sessionTodos, s1: d.sessionTodos.s1.map((t, i) => (i === 0 ? { ...t, status: "blocked" } : t)) },
      contextV4: { ...d.contextV4, turn: { state: "Waiting for you", elapsed: "4m", status: "Waiting for you" } },
      composer: { ...d.composer, placeholder: d.chat.composerHint },
      todoTabsV41: d.todoTabsV41.map(t => (t.id === "comments" ? { ...t, count: 6 } : t)),
      todos: d.todos.map(t => (t.id === "PLT-214" ? { ...t, status: "blocked", blockedOn: "Decision: how should the streaming export roll out?" } : t)),
    },
  };
}

// a phone thread opens at its latest item, as chats do: scroll a region to the end when its content overflows
const LATEST = `<script>addEventListener("load",function(){document.querySelectorAll(".h-mthread,.dpv__thread").forEach(function(m){if(m.scrollHeight>m.clientHeight+1)m.scrollTop=m.scrollHeight});document.querySelectorAll(".h-mtodo").forEach(function(m){if(m.scrollHeight<=m.clientHeight+1)return;var t=m.querySelector(".h-mtabs-sc"),y=t?t.offsetTop-4:m.scrollHeight,need=y+m.clientHeight-m.scrollHeight;if(need>0)m.style.paddingBottom=parseFloat(getComputedStyle(m).paddingBottom)+need+"px";m.scrollTop=y})})</script>`;

export function screensFor(v) {
  const S = {};

  // ---------------------------------------------------------------- shared workspace (the v4.1 shell, plus a Needs you tab)
  function shell(ctx, k, o) {
    const { p1, p2 } = openTabs(ctx, { a1: o.a1 === "needs" ? "" : o.a1, a2: "triage", focus: 1 });
    const h = s => ctx.href(s);
    // the same open-tab set on every screen; the operator's Needs you list is one more app tab
    const at = p1.tabs.findIndex(t => t.key === "todos");
    p1.tabs.splice(at + 1, 0, { key: "needs", kind: "app", title: "Needs you", icon: "alert", href: h("needs-you"), active: o.a1 === "needs" });
    // Kavya's chat is idle and asking: no running ring; an unread count when it is not the open tab
    for (const t of p1.tabs) if (t.key === "chat") { t.status = undefined; t.unread = o.a1 === "chat" ? 0 : 1; }
    const body2 = triagePaneBody(ctx);
    const pane1 = `<section class="h-pane surface h-p1 is-focused" aria-label="Pane 1: ${esc(o.label || "")}">${k.strip(p1, { back: false, session: false, add: true, layout: true })}${o.body1}</section>`;
    const pane2 = `<section class="h-pane surface h-p2" aria-label="Pane 2: Triage digest missing weekends">${k.strip(p2, { back: false, session: false, add: false, layout: false })}${body2}</section>`;
    const side = o.sidebar || "";
    return `<div class="h-app ${side ? "h-app--chat" : "h-app--ws"}">${k.rail(o.rail, { chat: o.rail === "chat" })}${side}<div class="h-work">${pane1}${GUTTER}${pane2}</div></div>`;
  }

  // ---------------------------------------------------------------- chat thread pieces
  function chatPieces(ctx0) {
    const ctx = blocked(ctx0);
    const k = kit(ctx);
    const c = chatParts(ctx);
    const cards = makeCards(ctx, k);
    return { ctx, k, c, cards };
  }
  // the inspector header says what the session is doing: idle, waiting for the operator
  const inspector = (c, k, o) => c.inspector(o).replace(k.dot("running"), `<span class="h-st h-st--warning" role="img" aria-label="Waiting">${k.ic("clock", 14)}</span>`);

  function chatBody(P, thread, { inspectorOpen = true } = {}) {
    const { ctx, k, c } = P;
    const expand = inspectorOpen ? "" : `<button class="h-pbtn dp__expand" type="button" aria-label="Show the context inspector" title="Show the context inspector (⌘.)">${k.ic("panelRight", 16)}</button>`;
    return `<div class="h-cpane"><div class="h-thread"><div class="h-chead">${c.todoLinks({ compact: true })}<span class="h-grow"></span>${expand}</div>
<div class="h-thread__scroll"><div class="h-thread__col">${thread}</div></div>
<div class="h-thread__foot dp-idle">${c.scheduled()}${c.composer()}</div></div>${inspectorOpen ? inspector(c, k, { open: ["todos", "model", "window"] }) : ""}</div>`;
  }
  const asst = (c, text) => `<div class="h-turn"><div class="h-prose">${c.md(text)}</div></div>`;

  // 1. chat: the open decision card in the thread, with the context inspector
  S.chat = ctx0 => {
    const P = chatPieces(ctx0);
    const { ctx, k, c, cards } = P;
    const thread = `${c.fold()}
${asst(c, "Both fixes are on the branch: staging never took the streaming path, and a retried page rewrote rows. Before I roll it out I need one call from you.")}
${cards.card({ v, state: "open", head: "chat", expanded: true })}`;
    return shell(ctx, k, { rail: "chat", a1: "chat", sidebar: c.chatList(), body1: chatBody(P, thread), label: "Nightly export streaming" });
  };

  // 2. chat-resolved: a stale card that was refused, a withdrawn card, and this decision answered
  S["chat-resolved"] = ctx0 => {
    const P = chatPieces(ctx0);
    const { ctx, k, c, cards } = P;
    const thread = `${cards.card({ v, state: "stale", head: "chat", dec: PAGE, tried: 0, via: "Needs you" })}
${cards.card({ v, state: "withdrawn", head: "chat", dec: WITHDRAWN })}
${cards.card({ v, state: "answered", head: "chat", via: "chat" })}`;
    return shell(ctx, k, { rail: "chat", a1: "chat", sidebar: c.chatList(), body1: chatBody(P, thread, { inspectorOpen: false }), label: "Nightly export streaming" });
  };

  // ---------------------------------------------------------------- Todo (desktop) with the decision as the blocker comment
  function todoBody(ctx0, { member = false, mobile = false } = {}) {
    const ctx = blocked(ctx0);
    const k = kit(ctx);
    const cards = makeCards(ctx, k);
    const { ic } = k;
    const t = todoParts(ctx);
    const text = member ? "Blocked · Waiting on Sam" : "Blocked · Waiting on you";
    const bigChip = k.chip(text, { tone: "danger", icon: ic("blocked", 12), sm: false });
    const railChip = `<span class="dp-status">${k.chip("Blocked", { tone: "danger", icon: ic("blocked", 12) })}<span class="h-quiet h-fs12">${member ? "Waiting on Sam" : "Waiting on you"}</span></span>`;
    const oldBig = k.stateChip("executing", ctx.data.todoExtra.statusElapsed, false);
    const oldRail = k.stateChip("executing");
    const comment = `<li class="h-cmt dp-cmt" data-k="comments">${k.emo("kavya", "sm")}<div class="h-cmt__b"><p class="dp-cmt__h"><strong>Kavya</strong><span class="h-when">Dec 13, 12:04</span><span class="dp-cmt__tag">asked for a decision</span></p>${cards.card({ v, state: member ? "readonly" : "open", head: "todo", expanded: !mobile && true, mobile })}</div></li>`;
    const TL = ctx.data.todoDetail.timeline;
    const cm = e => `<li class="h-cmt" data-k="comments">${k.emo(e.who, "sm")}<div class="h-cmt__b"><p class="h-cmt__h"><strong>${k.first(e.who)}</strong><span class="h-when">${e.when}</span></p><p class="h-cmt__t">${esc(e.text)}</p><p class="h-cmt__a"><button class="h-link" type="button">Reply</button><button class="h-link" type="button">Edit</button></p></div></li>`;
    const earlier = `<li><button class="dpC__toggle" type="button" aria-expanded="false">${ic("chevdown", 14)}<span>Show 4 earlier comments</span></button></li>`;
    const stream = `<ol class="h-stream" aria-label="Comments">${mobile ? "" : earlier + cm(TL[5])}${comment}</ol>`;
    return { ctx, k, t, bigChip, railChip, oldBig, oldRail, stream, cards };
  }
  const todoScreen = (member) => ctx0 => {
    const T = todoBody(ctx0, { member });
    const { ctx, k, t } = T;
    const head = t.head("md").replace(T.oldBig, T.bigChip);
    const side = t.side.replace(T.oldRail, T.railChip);
    const body1 = `<div class="h-todopage h-todotab">${t.crumbs}<div class="h-todopage__body"><div class="h-todomain"><div class="h-todomain__scroll">${head}${t.tabs("comments")}${T.stream}</div>${t.composer}</div>${side}</div></div>`;
    return shell(ctx, k, { rail: "todos", a1: "todo", body1, label: ctx.data.todoDetail.id });
  };
  S["todo-comments"] = todoScreen(false);
  S["member-readonly"] = todoScreen(true);

  // ---------------------------------------------------------------- Needs you, as a tab
  S["needs-you"] = ctx0 => {
    const ctx = blocked(ctx0);
    const k = kit(ctx);
    const cards = makeCards(ctx, k);
    const { ic } = k;
    const t = ctx.data.todos.find(x => x.id === PROSE.id);
    const prose = `<article class="dp dpn__entry" aria-label="${PROSE.id} ${esc(PROSE.title)}"><header class="dp__todo">${k.glyph("blocked", 16)}<span class="dp__ttl" title="${esc(PROSE.title)}">${esc(PROSE.title)}</span><span class="h-id">${PROSE.id}</span></header>
<header class="dp__head">${k.emo(PROSE.who, "sm")}<p class="dp__by"><strong>${k.first(PROSE.who)}</strong> is waiting on you<span class="h-when"> · ${PROSE.ago}</span></p></header>
<p class="dpn__quote">${cards.I("quote", 16)}<span>${esc(t.blockedOn)}</span></p>
<div class="dpn__acts">${k.btn("Unblock…", { v: "secondary", icon: "", trail: ic("chevdown", 14) })}${k.btn("Open", { v: "ghost" })}</div></article>`;
    const body1 = `<div class="dpn">
<div class="dpn__scroll"><div class="dpn__col"><header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">Needs you</h1><p class="h-sub h-num">2 waiting on you</p></div></header><div class="dpn__group">${k.glyph("blocked", 16)}<h2>Blocked</h2><span class="h-count">2</span></div>
${cards.card({ v, state: "open", head: "needs", expanded: v !== "C" })}
${prose}</div></div></div>`;
    return shell(ctx, k, { rail: "todos", a1: "needs", body1, label: "Needs you" });
  };

  // ---------------------------------------------------------------- phone
  S["m-chat"] = ctx0 => {
    const P = chatPieces(ctx0);
    const { ctx, k, c, cards } = P;
    const { data } = ctx;
    const { ic, btn } = k;
    const Ss = data.chat.session, X = data.contextV4;
    const T = data.sessionTodos.s1, main = T[0];
    const { p1, p2 } = openTabs(ctx, { a1: "chat", a2: "", focus: 1 });
    const MHREF = { todos: "#", calendar: "#", console: "#", todo: "m-todo", image: "#", chat: "m-chat" };
    const pick = key => [...p1.tabs, ...p2.tabs].find(t => t.key === key);
    const order = ["chat", "console", "settings", "triage", "todo", "image", "todos", "calendar"].map(pick).map(t => ({ ...t, status: t.key === "chat" ? undefined : t.status, href: MHREF[t.key] && MHREF[t.key] !== "#" ? ctx.href(MHREF[t.key]) : "#" }));
    const KIND = { todo: "listTodo", image: "image", log: "file", console: "terminal" };
    const lead = t => t.kind === "chat" ? `<span class="h-tl h-tl--emo" aria-hidden="true"><span class="h-tl__e">${data.avatar[t.who]}</span></span>` : `<span class="h-tl ${t.status === "running" ? "is-running" : ""}" aria-hidden="true">${ic(t.kind === "app" ? t.icon : KIND[t.kind], 16)}</span>`;
    const mtab = t => `<a class="h-mstab ${t.active ? "is-active" : ""} ${t.unread ? "is-unread" : ""}" role="tab" href="${t.href}" aria-selected="${!!t.active}">${lead(t)}<span class="h-mstab__t ${t.kind === "todo" || t.kind === "image" ? "h-mono" : ""}">${esc(t.title)}</span>${t.status === "running" ? '<span class="h-sr">, running</span>' : ""}${t.unread ? `<span class="h-tbadge" role="img" aria-label="${t.unread} unread">${t.unread}</span>` : ""}</a>`;
    return `<div class="h-m h-m--chat">
<header class="h-mnav">${btn("Back to chats", { v: "ghost", only: true, icon: ic("back", 22) })}<h1 class="h-mnav__t">${esc(Ss.title)}</h1>${btn("New chat", { v: "ghost", only: true, icon: ic("pen", 20) })}${btn("More actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>
<div class="h-mlinks"><a class="h-tlink h-tlink--main h-tlink--m" href="${ctx.href("m-todo")}" title="Main Todo: ${esc(main.title)}">${k.glyph(main.status, 14)}<span class="h-tlink__id h-mono">${main.id}</span><span class="h-tlink__t">${esc(main.title)}</span></a><button class="h-tlink h-tlink--more" type="button" aria-label="2 more Todos this chat was mentioned on">+${T.length - 1}</button></div>
<div class="h-mstrip" role="tablist" aria-label="Open tabs">${order.map(mtab).join("")}</div>
<main class="h-mthread dpm-thread"><div class="h-thread__col">${cards.card({ v, state: "open", head: "chat", mobile: true, expanded: true })}</div></main>
<footer class="h-mfoot dp-idle">${c.composer({ mobile: true })}</footer>
${LATEST}</div>`;
  };

  S["m-todo"] = ctx0 => {
    const T = todoBody(ctx0, { mobile: true });
    const { ctx, k, t } = T;
    const { ic, btn } = k;
    const TD = ctx.data.todoDetail;
    const head = t.chips.replace(T.oldBig, T.bigChip);
    const stream = T.stream;
    return `<div class="h-m h-m--todo">
<header class="h-mnav h-mnav--todo"><a class="h-mback" href="${ctx.href("m-board")}" aria-label="Back to Todos">${ic("back", 22)}<span>Todos</span></a><span class="h-mnav__id h-mono">${TD.id}</span>${btn("Copy link", { v: "ghost", only: true, icon: ic("link", 20) })}${btn("More actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>
<main class="h-mtodo"><div class="h-mtodo__head"><h1 class="h-mtodo__t">${esc(TD.title)}</h1>${head}</div>
<div class="h-mtabs-sc">${t.tabs("comments")}</div>
${stream}</main>
<footer class="h-mtodo__foot"><form class="h-cmtbox" onsubmit="return false">${btn("Attach", { v: "ghost", only: true, icon: ic("paperclip", 18) })}<input class="h-cmtbox__in" type="text" placeholder="Comment…" aria-label="Comment">${btn("Comment", { v: "primary", only: true, icon: ic("up", 18) })}</form></footer>
${LATEST}</div>`;
  };

  // voice: the shipped voice UI (caption line above the composer, mic control, End voice mode), restyled in Hero
  const voice = (ctx0, { answered }) => {
    const ctx = blocked(ctx0);
    const k = kit(ctx);
    const cards = makeCards(ctx, k);
    const { ic, btn, chip } = k;
    const I = cards.I;
    const Ss = ctx.data.chat.session;
    const label = MAIN.options[MAIN.answer.idx].label;
    const ol = `<ol aria-label="Options read aloud">${MAIN.options.map((o, i) => `<li class="${i === MAIN.answer.idx ? "is-heard" : ""}">${cards.num(i + 1)}<span>${esc(o.label)}${i === MAIN.rec ? ` ${cards.recChip()}` : ""}</span></li>`).join("")}</ol>`;
    const kavya = `<p class="dpv__who">${k.emo("kavya", "sm")}<span><strong>Kavya</strong> · spoken</span></p>`;
    const readout = `<div class="dpv__say">${kavya}<div class="dpv__read"><p class="dpv__line">${esc(MAIN.question)}</p>${ol}<p class="dpv__line">I'd go with option ${MAIN.rec + 1}, ${esc(MAIN.options[MAIN.rec].label)}. Or say something else.</p></div></div>`;
    const me = text => `<div class="dpv__me"><div class="h-bubble">${I("mic", 14)}<span>${text}</span></div><span class="h-umsg__time">12:06</span></div>`;
    const confirmLine = `<div class="dpv__say">${kavya}<p class="dpv__line">Send: option 2, ${esc(label)}?</p></div>`;
    const m0 = ctx.data.chat.messages[0];
    const asked = `<div class="h-umsg"><div class="h-bubble">${esc(m0.text)}</div></div>`;
    const intro = `${asked}<div class="dpv__say">${kavya}<p class="dpv__line">The fix passes on staging. I need one call from you.</p></div>`;
    const status = answered ? ["Listening", "Voice mode on"] : ["Say yes or no", "Or tap a button"];
    const caption = `<footer class="dpv__caption"><span class="dpv__mic" aria-hidden="true">${I(answered ? "mic" : "wave", 20)}</span><div class="dpv__status" role="status" aria-live="polite"><b>${status[0]}</b><span>${status[1]}</span></div>${btn("End voice mode", { v: "secondary", icon: I("hangup", 16), cls: "dpv__end" })}</footer>`;
    const nav = `<header class="h-mnav">${btn("Back to chats", { v: "ghost", only: true, icon: ic("back", 22) })}<h1 class="h-mnav__t">${esc(Ss.title)}</h1>${btn("More actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>`;
    const bar = `<div class="dpv__bar">${chip("Voice mode on", { tone: "accent", icon: I("wave", 12) })}<span class="dpv__time h-num" aria-label="Call length">02:14</span></div>`;
    if (!answered) {
      return `<div class="h-m h-m--voice dpv--${v}">${nav}${bar}<main class="dpv__thread">${intro}${readout}${me("Two")}</main>
<section class="dpv__panel" aria-label="Confirm your answer"><p class="dpv__ask">Send: option 2, ${esc(label)}?</p><div class="dpv__yn">${btn("Yes", { v: "primary", only: false, icon: ic("check", 18) })}${btn("No", { v: "secondary", icon: ic("x", 18) })}</div><div class="dpv__later">${btn("Cancel, decide later", { v: "tertiary" })}</div></section>${caption}</div>`;
    }
    return `<div class="h-m h-m--voice dpv--${v}">${nav}${bar}<main class="dpv__thread">${intro}${confirmLine}${me("Yes")}
${cards.card({ v, state: "answered", head: "chat", mobile: true, via: "voice", answer: { idx: MAIN.answer.idx, by: "you", at: "12:06" } })}
<div class="dpv__say">${kavya}<p class="dpv__line">Sent. Kavya is picking it up.</p></div></main>${caption}</div>`;
  };
  S["m-voice"] = ctx0 => voice(ctx0, { answered: false });
  S["m-voice-answered"] = ctx0 => voice(ctx0, { answered: true }).replace("h-m--voice", "h-m--voice h-m--voice-done");

  return S;
}

export const SCREEN_IDS = ["chat", "chat-resolved", "todo-comments", "needs-you", "member-readonly", "m-chat", "m-todo", "m-voice", "m-voice-answered"];
