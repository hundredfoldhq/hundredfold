import { kit, esc } from "./kit.mjs";
import { todoParts } from "./pages.mjs";
import { triagePaneBody } from "./chat.mjs";

// v4.1, one tab system: every desktop screen renders the SAME open-tab set, defined once here.
// The rail and the section sidebar only change what you can open; the panes, their tabs and the split
// stay put, and each screen only changes which tab is active (and which pane has focus).
//
// Pane 1 (two thirds): app tabs (Todos board, Settings, Org, Cron, Limits; icon only until
// active), then the PLT-214 group led by the Todo itself, with its Nightly export chat and "export tests" console.
// The Calendar is NOT an app tab: it is a regular tab (icon, title, close button) that appears after the others,
// where it lands because it was opened last ("View all" in the Calendar sidebar opens or focuses it).
// Pane 2 (one third): the Triage chat, the memory-profile.png image and the staging-timeout.log preview.
export const APPS = [
  { key: "todos", title: "Todos", icon: "listChecks", screen: "board" },
  { key: "settings", title: "Settings", icon: "settings", screen: "settings" },
  { key: "org", title: "Org", icon: "org", screen: "org" },
  { key: "cron", title: "Cron", icon: "cron", screen: "utility" },
  { key: "limits", title: "Limits", icon: "limits", screen: "limits" },
];
export const GROUPS = { "PLT-214": { label: "PLT-214", tone: "blue", title: "Nightly export times out on large tenants" } };

export function openTabs(ctx, { a1 = "chat", a2 = "triage", focus = 1, cal = false, mem = false } = {}) {
  const { data } = ctx;
  const h = s => ctx.href(s);
  const chat = data.panes[0].tabs[1], triage = data.panes[1].tabs[1];
  const k1 = data.consoles.tabs[0];
  // Memory joins the app tabs on its own screens only, so every other screen keeps the strip it had.
  const apps = mem ? [...APPS, { key: "memory", title: "Memory", icon: "brain", screen: "mem-list" }] : APPS;
  const p1 = [
    ...apps.map(a => ({ key: a.key, kind: "app", title: a.title, icon: a.icon, href: h(a.screen) })),
    { key: "todo", kind: "todo", title: data.todoDetail.id, group: "PLT-214", href: h("todo") },
    { key: "chat", kind: "chat", title: chat.title, who: chat.who, status: chat.status, group: "PLT-214", href: h("chat") },
    { key: "console", kind: "console", title: k1.title, status: k1.status, group: "PLT-214", href: h("console") },
    // opened last, so it sits last; only present once opened (cal), never pinned to the front
    ...(cal ? [{ key: "calendar", kind: "calendar", title: "Calendar", href: h("calendar") }] : []),
  ].map(t => ({ ...t, active: t.key === a1 }));
  const p2 = [
    { key: "triage", kind: "chat", title: triage.title, who: triage.who, unread: 2, href: h("chat") },
    { key: "image", kind: "image", title: data.viewer.file.name, href: h("viewer") },
    { key: "log", kind: "log", title: "staging-timeout.log", preview: true, href: "#" },
  ].map(t => ({ ...t, active: t.key === a2 }));
  return { p1: { tabs: p1, groups: GROUPS, focused: focus === 1 }, p2: { tabs: p2, groups: GROUPS, focused: focus === 2 } };
}

// The PLT-214 Todo at pane width (Overview), kept for any pane that shows the Todo narrow.
export function todoPaneBody(ctx) {
  const t = todoParts(ctx);
  return `<div class="h-todopane"><div class="h-todopane__scroll">${t.crumbs}${t.head("md")}${t.tabs("overview")}${t.overview}</div></div>`;
}

const GUTTER = `<div class="h-gutter" role="separator" aria-orientation="vertical" aria-label="Resize panes" aria-valuenow="67" tabindex="0"><span class="h-gutter__grip" aria-hidden="true"></span></div>`;

// shell(ctx, o): the workspace every desktop screen uses.
//  o.cal      true once the Calendar tab has been opened (View all): it joins pane 1's strip as a regular tab
//  o.mem      true on the Memory screens: its app tab joins the others
//  o.rail     rail item that is current (the section)
//  o.sidebar  the section's sidebar html ("" for sections whose rail item just opens a tab)
//  o.a1/o.a2  active tab keys in pane 1 / pane 2; o.focus 1|2
//  o.body1/o.body2  the active tabs' contents (body2 defaults to the Triage chat)
//  o.label1/o.label2  pane names for assistive tech; o.status1/o.status2 a state dot at the strip's end
//  o.extra1   html placed right after pane 1's strip (a hover card, for instance)
//  o.cls1/o.cls2/o.workCls/o.appCls  extra classes; o.after html inside the work area (overlays)
export function shell(ctx, o) {
  const k = kit(ctx);
  const { p1, p2 } = openTabs(ctx, o);
  if (o.hoverAt) p1.hoverAt = o.hoverAt;
  const focus = o.focus || 1;
  const body2 = o.body2 ?? triagePaneBody(ctx);
  const pane1 = `<section class="h-pane surface h-p1 ${focus === 1 ? "is-focused" : ""} ${o.cls1 || ""}" aria-label="Pane 1: ${esc(o.label1 || "")}">${k.strip(p1, { back: false, session: false, add: true, layout: true })}${o.extra1 || ""}${o.body1}</section>`;
  const pane2 = `<section class="h-pane surface h-p2 ${focus === 2 ? "is-focused" : ""} ${o.cls2 || ""}" aria-label="Pane 2: ${esc(o.label2 || "Triage digest missing weekends")}">${k.strip(p2, { back: false, session: false, add: false, layout: false })}${body2}</section>`;
  const side = o.sidebar || "";
  return `<div class="h-app ${side ? "h-app--chat" : "h-app--ws"} ${o.appCls || ""}">${k.rail(o.rail, { chat: o.rail === "chat" })}${side}<div class="h-work ${o.workCls || ""}">${pane1}${GUTTER}${pane2}${o.after || ""}</div></div>`;
}
