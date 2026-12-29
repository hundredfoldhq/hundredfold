// The shipped shell (rail, sidebar, tab strip, phone bars), so a mock-up can be laid beside a photograph of the product.
import { ic } from "./icons.mjs";
import { esc } from "./grid.mjs";

const RAIL = [["PanelLeft", "Hide the sidebar"], ["Search", "Search"], ["MessageSquare", "Chats"], ["SquareTerminal", "Consoles"], ["Calendar", "Calendar", "cal-side"], ["ListChecks", "Todos", "cal-planned"], ["NotebookPen", "Notes"], ["Users", "Org"], ["Clock", "Cron"], ["Gauge", "Limits"], ["ChartBar", "Statistics"], ["Rocket", "Auto-Dispatch"], ["Workflow", "Hooks"], ["Activity", "Activity"], ["Zap", "Skills"], ["Settings", "Settings"]];
export const btn = (label, { icon, kind = "soft", cls = "", aria, attrs = "", size = 14 } = {}) => `<button type="button" class="bt bt--${kind}${label ? "" : " bt--icon"} ${cls}"${aria ? ` aria-label="${esc(aria)}"` : ""} ${attrs}>${icon ? ic(icon, label ? size : 16) : ""}${label ? `<span>${label}</span>` : ""}</button>`;

export function tabs(list, { mark } = {}) {
  return `<div class="tabs-strip" role="tablist" aria-label="Open tabs">${list.map((t, i) => `<div class="tab${t.on ? " is-on" : ""}${mark === i ? " has-mark" : ""}" role="tab" aria-selected="${!!t.on}" tabindex="${t.on ? 0 : -1}">${ic(t.icon, 14)}<span>${esc(t.name)}</span>${t.on ? `<span class="tab__x">${ic("X", 12)}</span>` : ""}</div>`).join("")}${mark === list.length ? '<span class="tabs-mark"></span>' : ""}<span class="grow"></span>${btn("", { icon: "MoreHorizontal", kind: "ghost", aria: "Tab options" })}</div>`;
}
export const CAL_TABS = [{ icon: "MessageSquare", name: "Chat layout" }, { icon: "ListChecks", name: "STU-28 Onboarding guide" }, { icon: "Calendar", name: "Calendar", on: true }];
export const CHAT_TABS = [{ icon: "MessageSquare", name: "Chat layout", on: true }, { icon: "ListChecks", name: "STU-28 Onboarding guide" }, { icon: "SquareTerminal", name: "export tests" }];

export function desktop({ active = "Calendar", sidebar, panes, overlay = "", href }) {
  return `<div class="app"><nav class="rail" aria-label="Primary">${RAIL.map(([i, l, to]) => `<a href="${to ? href(to) : "#"}" class="rail__i${l === active ? " is-on" : ""}" aria-label="${l}"${l === active ? ' aria-current="page"' : ""}>${ic(i, 20)}</a>`).join("")}</nav>
  ${sidebar ? `<aside class="side" aria-label="${active}">${sidebar}</aside>` : ""}<main class="work">${panes}</main></div>${overlay}`;
}
export const pane = (strip, body, cls = "") => `<section class="pane ${cls}">${strip}<div class="pane__b">${body}</div></section>`;

export const chatPane = () => `<div class="chat"><div class="chat__m"><p class="chat__u">Can you check why the composer jumps when the sidebar opens?</p><div class="chat__a"><p>The composer measures its height before the sidebar has finished resizing, so it takes the wide layout for one frame and then corrects itself.</p><p>I moved the measurement to the resize observer the thread already uses. It settles in one pass now, and the two layout tests that failed on the branch pass.</p></div><p class="chat__u">Good. Open a pull request with a recording.</p><div class="chat__a"><p>Recording both widths now. I'll post the link here when the checks finish.</p></div></div><div class="chat__c"><span>Type a message…</span><div>${btn("", { icon: "Plus", kind: "ghost", aria: "Attach" })}<span class="grow"></span>${btn("", { icon: "ArrowUp", kind: "main", aria: "Send" })}</div></div></div>`;

export const phone = ({ body, overlay = "", href }) => `<div class="ph"><main class="ph__b">${body}</main><nav class="ph__nav" aria-label="Primary">${[["MessageSquare", "Chat"], ["ListChecks", "Todos"], ["Calendar", "Calendar", "m-day"], ["MoreHorizontal", "More"]].map(([i, l, to]) => `<a href="${to ? href(to) : "#"}" aria-label="${l}"${l === "Calendar" ? ' class="is-on" aria-current="page"' : ""}>${ic(i, 24)}</a>`).join("")}</nav></div>${overlay}`;
