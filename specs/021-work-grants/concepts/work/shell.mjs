// The Hero workspace with one pane, so the Work page has the width it needs (the layout menu's "Single"). The tab
// strip is the shared open-tab set with a Work (or Capacity) tab added; the rail has one new item.
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { openTabs } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/shell.mjs";

const RAILICON = { chat: "chat", consoles: "terminal", calendar: "calendar", todos: "listChecks", notes: "notes", org: "org", cron: "cron", limits: "limits", dispatch: "route", hooks: "hook", activity: "pulse", skills: "skills", settings: "settings", work: "gauge", capacity: "gauge" };

// items: the rail, with Work added after Limits; concept B swaps Auto-Dispatch for Capacity
export function railItems(data, { capacity = false } = {}) {
  const out = [];
  for (const r of data.railV4) {
    if (r.id === "dispatch" && capacity) continue;
    out.push(r);
    if (r.id === "limits" && !capacity) out.push({ id: "work", label: "Work", screen: null });
    if (r.id === "limits" && capacity) out.push({ id: "capacity", label: "Capacity", screen: null });
  }
  return out;
}
export function rail(ctx, k, active, opts = {}) {
  const items = railItems(ctx.data, opts);
  return `<nav class="h-rail" aria-label="Main">
<a class="h-rail__brand" href="${ctx.href("chat")}" aria-label="${ctx.data.brand.name}">${k.mark(32)}<span class="h-rail__pill" aria-hidden="true">${ctx.data.brand.name}</span></a>
<ul class="h-rail__list">${items.map(r => `<li><a class="h-rail__item ${active === r.id ? "is-active" : ""}" href="#" aria-label="${r.label}" ${active === r.id ? 'aria-current="page"' : ""}>${k.ic(RAILICON[r.id], 20)}<span class="h-rail__pill" aria-hidden="true">${r.label}</span></a></li>`).join("")}</ul></nav>`;
}

// desktop: rail, then one surface pane whose strip holds the shared tabs; `tabKey` is the active one
export function desktop(ctx, { active = "work", title = "Work", body, tabKey = "work", capacity = false, label = title }) {
  const k = kit(ctx);
  const { p1 } = openTabs(ctx, { a1: tabKey === "work" ? "" : tabKey, a2: "triage", focus: 1 });
  const at = p1.tabs.findIndex(t => t.key === "limits");
  if (tabKey === "work") p1.tabs.splice(at + 1, 0, { key: "work", kind: "app", title, icon: "gauge", href: "#", active: true });
  // the shared strip's Work tab sits with the other app tabs; for Settings the Work tab is present but not active
  else p1.tabs.splice(at + 1, 0, { key: "work", kind: "app", title, icon: "gauge", href: "#", active: false });
  // the Todo group's chat is idle; no unread count here
  for (const t of p1.tabs) if (t.key === "chat") { t.status = undefined; t.unread = 0; }
  return `<div class="h-app h-app--ws">${rail(ctx, k, active, { capacity })}<div class="h-work h-work--solo"><section class="h-pane surface h-p1 is-focused" aria-label="${esc(label)}">${k.strip(p1, { back: false, session: false, add: true, layout: true })}${body}</section></div></div>`;
}

// phone: a large title, the page, and the shared tab bar with More selected (Work lives in the More sheet)
export function phone(ctx, k, { title = "Work", head = "", main, foot = "", cls = "" }) {
  return `<div class="h-m w-m ${cls}"><header class="h-mhead w-mhead"><h1 class="h-mtitle">${title}</h1>${head}</header><main class="w-m__main">${main}</main>${foot || k.tabBar("more")}</div>`;
}
